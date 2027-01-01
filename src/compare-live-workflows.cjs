const fs = require('fs');
const path = require('path');

const dir = fs.readFileSync('./backups/latest-backup-path.txt', 'utf8').trim();
const manifest = JSON.parse(
  fs.readFileSync(path.join(dir, 'backup-manifest.json'), 'utf8')
);

for (const item of manifest.filter(x => /^WF_0[1-9]_|^WF_10_/.test(x.name))) {
  const live = JSON.parse(fs.readFileSync(path.join(dir, item.file), 'utf8'));
  const local = JSON.parse(fs.readFileSync(path.join('./workflows', item.name + '.json'), 'utf8'));

  const liveNodes = new Map(live.nodes.map(n => [n.name, n]));
  const localNodes = new Map(local.nodes.map(n => [n.name, n]));

  const added = [...localNodes.keys()].filter(n => !liveNodes.has(n));
  const removed = [...liveNodes.keys()].filter(n => !localNodes.has(n));
  const changed = [];

  for (const [name, node] of localNodes) {
    const old = liveNodes.get(name);
    if (old && (
      old.type !== node.type ||
      JSON.stringify(old.parameters) !== JSON.stringify(node.parameters) ||
      JSON.stringify(old.position) !== JSON.stringify(node.position)
    )) changed.push(name);
  }

  const connectionsChanged =
    JSON.stringify(live.connections) !== JSON.stringify(local.connections);

  console.log('\n' + item.name);
  console.log('  Added nodes:', added.length ? added.join(', ') : 'None');
  console.log('  Removed nodes:', removed.length ? removed.join(', ') : 'None');
  console.log('  Changed nodes:', changed.length ? changed.join(', ') : 'None');
  console.log('  Connections changed:', connectionsChanged);
}
