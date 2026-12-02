async function claimAndPublish({ claim, prepare = async () => {}, publish, complete = async () => {} }) {
  const claimResult = await claim();
  if (!claimResult || !claimResult.claimed) return { claimed: false, duplicate: true };
  try {
    await prepare(claimResult.opportunityId);
    const result = await publish(claimResult.opportunityId);
    await complete(claimResult.opportunityId, result);
    return { claimed: true, opportunityId: claimResult.opportunityId, result };
  } catch (error) {
    error.opportunityId = claimResult.opportunityId;
    throw error;
  }
}

module.exports = { claimAndPublish };
