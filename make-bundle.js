// Makes the signed in-app update files from a finished build.
//   node make-bundle.js <version> <minShell> <output folder>
// Run both build scripts first. The private key stays outside the project.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const [version, minShell, out] = process.argv.slice(2);
if (!/^\d+\.\d+\.\d+$/.test(version) || !/^\d+\.\d+\.\d+$/.test(minShell) || !out) throw new Error('usage: node make-bundle.js 1.5.1 1.5.0 <folder>');
const key = crypto.createPrivateKey(fs.readFileSync('C:/Seraph/keys/update-key.pem'));
const shared = ['index.html', 'ui.js', 'agent.js', 'brain.js', 'modes.js', 'work.js', 'knowledge.js'];
const from = { windows: ['C:/Seraph/build/stage', [...shared, 'manifest.json']], android: ['C:/Seraph/build/apk/assets', [...shared, 'android.js']] };

fs.mkdirSync(out, { recursive: true });
const list = {};
for (const [platform, [dir, names]] of Object.entries(from)) {
  const files = Object.fromEntries(names.map(n => [n, fs.readFileSync(path.join(dir, n), 'utf8')]));
  if (!files['index.html'].includes(`const VERSION="${version}";`)) throw new Error(`${platform} build is not version ${version}`);
  const bytes = Buffer.from(JSON.stringify({ platform, version, minShell, files }));
  const name = `AngelHostingAI-${platform}-${version}.update.json`;
  fs.writeFileSync(path.join(out, name), bytes);
  list[platform] = { url: 'https://angelhosting.xyz/ai-models/' + name, signature: crypto.sign('sha256', bytes, key).toString('base64') };
}
fs.writeFileSync(path.join(out, 'bundles.json'), JSON.stringify(list));
console.log('signed', Object.keys(list).join(' and '), version);
