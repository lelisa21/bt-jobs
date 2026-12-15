import crypto from 'crypto';
import cfg from '../config.js';
import queue from '../storage/publish-queue-store.js';
import seenStore from '../storage/seen-store.js';
import opportunityStore from '../storage/opportunity-store.js';
import publishLog from '../storage/publish-log-store.js';
import postDeliveryModule from './post-delivery.js';
const { deliverPost, retryPendingDirectMessages } = postDeliveryModule;
import telegramModule from '../integrations/telegram.js';
const { sendPost } = telegramModule;
import telegramPostModule from '../presentation/telegram-post.js';
const { buildOpportunityPost } = telegramPostModule;
import retryPolicyModule from './retry-policy.js';
const { retryAt } = retryPolicyModule;
import supabaseModule from '../integrations/supabase.js';
const { getSupabaseClient, requireNoError } = supabaseModule;
import ownerAlertModule from '../integrations/owner-alert.js';
const { alertOwner } = ownerAlertModule;
let lastMessageAt = 0;

async function rateLimitedSend(payload) {
  const wait = lastMessageAt + 3000 - Date.now();
  if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
  lastMessageAt = Date.now();
  return sendPost(payload);
}

function deliveryKey(sourceUrl, channelId) {
  return `u:${crypto.createHash('sha1').update(`${sourceUrl}|${channelId}`).digest('hex').slice(0, 16)}`;
}

async function processOne() {
  if (!cfg.postingEnabled) return { skipped: true, reason: 'posting is disabled' };
  const entry = await queue.claimDue();
  if (!entry) {
    if (cfg.telegramDmEnabled) {
      const result = await retryPendingDirectMessages({ store: seenStore, sendPost: rateLimitedSend, dmChatId: cfg.telegramDmChatId, limit: 1 });
      if (result.delivered.length) {
        const delivered = result.delivered[0];
        await publishLog.append({
          trigger: 'publish-worker-dm-retry', status: 'dm-delivered', title: delivered.entry.title,
          sourceUrl: delivered.entry.sourceUrl, messageId: delivered.message && delivered.message.message_id,
          channelMessageId: delivered.entry.channelMessageId,
          telegramMessageIds: [],
          dmMessageIds: (delivered.messages || []).map((message) => message.message_id).filter(Boolean),
        });
        return { dmRetried: true, title: delivered.entry.title };
      }
      if (result.failures.length) return { dmRetryFailed: true, error: result.failures[0].error.message };
    }
    return { skipped: false, idle: true };
  }
  const opportunity = entry.opportunity;
  const channel = entry.channel;
  const data = { ...(opportunity.data || {}), apply: opportunity.apply || (opportunity.data && opportunity.data.apply) || {} };
  const item = { url: opportunity.source_url, source: data.source || 'source' };
  const rendered = opportunity.rendered || buildOpportunityPost(opportunity.category, data, item, channel.handle || cfg.channelHandle, { followFooter: channel.follow_footer || undefined });
  const sourceKey = deliveryKey(opportunity.source_url, channel.id);
  let delivery;
  try {
    delivery = await deliverPost({
      store: seenStore,
      sendPost: (payload) => rateLimitedSend({ ...payload, disableWebPagePreview: false }),
      sourceKey,
      canonicalKey: `c:${opportunity.id}:${channel.id}`,
      title: data.title,
      sourceUrl: opportunity.source_url,
      messages: rendered.messages,
      channelChatId: channel.telegram_chat_id,
      dmChatId: cfg.telegramDmEnabled && String(channel.telegram_chat_id) === String(cfg.channelId) ? cfg.telegramDmChatId : null,
    });
  } catch (error) {
    if (error.ambiguous) {
      await queue.update(entry.id, { status: 'needs_review', last_error: error.message });
      await opportunityStore.updateStatus(opportunity.id, 'needs_review', { reject_code: 'AMBIGUOUS_TELEGRAM_SEND', reject_reason: error.message });
      await alertOwner(`Telegram delivery needs review for ${data.title}: ${error.message}`);
      return { sent: false, needsReview: true, error: error.message, queueId: entry.id };
    }
    if (entry.attempts >= 5) {
      await queue.update(entry.id, { status: 'failed', last_error: error.message });
      await opportunityStore.updateStatus(opportunity.id, 'failed', { reject_code: 'PUBLISH_FAILED', reject_reason: error.message });
      await alertOwner(`Publishing failed after five attempts for ${data.title}: ${error.message}`);
      return { sent: false, failed: true, error: error.message, queueId: entry.id };
    }
    await queue.update(entry.id, {
      status: 'queued',
      last_error: error.message,
      next_attempt_at: retryAt(entry.attempts).toISOString(),
    });
    return { sent: false, retrying: true, error: error.message, queueId: entry.id };
  }

  try {
    await publishLog.append({
      trigger: 'publish-worker',
      status: delivery.dmError ? 'channel-posted-dm-pending' : 'posted',
      title: data.title,
      company: data.organisation || data.company,
      sourceUrl: opportunity.source_url,
      messageId: delivery.channelMessage && delivery.channelMessage.message_id,
      channelMessageId: delivery.channelMessage && delivery.channelMessage.message_id,
      telegramMessageIds: (delivery.channelMessages || []).map((message) => message.message_id).filter(Boolean),
      dmMessageId: delivery.dmMessage && delivery.dmMessage.message_id,
      dmMessageIds: (delivery.dmMessages || []).map((message) => message.message_id).filter(Boolean),
      dmStatus: delivery.dmError ? 'pending' : cfg.telegramDmEnabled ? 'sent' : 'not-configured',
      channelId: channel.id,
    });
    await queue.update(entry.id, { status: 'published', last_error: null, telegram_message_ids: (delivery.channelMessages || []).map((message) => message.message_id).filter(Boolean) });
    const { data: pending, error } = await getSupabaseClient()
      .from('publish_queue').select('id').eq('opportunity_id', opportunity.id).in('status', ['queued', 'publishing']).limit(1);
    requireNoError(error, 'remaining opportunity queue lookup');
    if (!pending || !pending.length) await opportunityStore.updateStatus(opportunity.id, 'published');
    return { sent: true, queueId: entry.id, opportunityId: opportunity.id, channelId: channel.id };
  } catch (error) {
    await queue.update(entry.id, { status: 'needs_review', last_error: `Message sent but queue finalization failed: ${error.message}` });
    await opportunityStore.updateStatus(opportunity.id, 'needs_review', { reject_code: 'PUBLISH_FINALIZATION_FAILED', reject_reason: error.message });
    await alertOwner(`Message was sent but publish history needs review for ${data.title}: ${error.message}`);
    return { sent: true, needsReview: true, error: error.message, queueId: entry.id };
  }
}

export default { processOne, deliveryKey };
