const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const source = path.join(root, 'public');
const output = path.join(root, 'dist');

fs.mkdirSync(output, { recursive: true });
fs.cpSync(source, output, { recursive: true, force: true });
console.log(`Static portal built at ${output}`);
