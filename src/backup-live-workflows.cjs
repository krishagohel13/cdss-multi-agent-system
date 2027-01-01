const fs = require('fs');
const path = require('path');

async function main() {
  const env = Object.fromEntries(
    fs.readFileSync('.env', 'utf8')
      .split(/\r?\n/)
      .filter(line => line.trim() && !line.trim().startsWith('#'))
      .map(line => {
        const i = line.indexOf('=');
        return [line.slice(0, i).trim(), line.slice(i + 1).trim().replace(/^["']|["']$/g, '')];
      })
  );

  const base = env.N8N_BASE_URL.replace(/\/+$/, '');
  const key = env.N8N_API_KEY;
  const backupDir = fs.readFileSync('./backups/latest-backup-path.txt', 'utf8').trim();

  if (!key) throw new Error('N8N_API_KEY is missing.');
  if (!fs.existsSync(backupDir)) throw new Error('Backup directory does not exist.');

  async function api(url) {
    const response = await fetch(url, {
      headers: { 'X-N8N-API-KEY': key }
    });
    if (!response.ok) throw new Error(`n8n API returned HTTP ${response.status}.`);
    return response.json();
  }

  let workflows = [];
  let cursor = null;

  do {
    const url = new URL(`${base}/api/v1/workflows`);
    url.searchParams.set('limit', '250');
    if (cursor) url.searchParams.set('cursor', cursor);

    const page = await api(url);
    workflows.push(...(page.data || []));
    cursor = page.nextCursor || null;
  } while (cursor);

  if (!workflows.length) throw new Error('No workflows returned. Backup stopped.');

  const manifest = [];

  for (const item of workflows) {
    const workflow = await api(`${base}/api/v1/workflows/${encodeURIComponent(item.id)}`);
    const safeName = (workflow.name || item.name || 'workflow')
      .replace(/[^a-z0-9_-]/gi, '_');

    const filename = `${safeName}_${item.id}.json`;
    fs.writeFileSync(
      path.join(backupDir, filename),
      JSON.stringify(workflow, null, 2)
    );

    manifest.push({
      id: item.id,
      name: workflow.name || item.name,
      active: workflow.active,
      file: filename
    });

    console.log(`Backed up: ${workflow.name || item.name}`);
  }

  fs.writeFileSync(
    path.join(backupDir, 'backup-manifest.json'),
    JSON.stringify(manifest, null, 2)
  );

  console.log('\nBACKUP COMPLETE');
  console.log('Workflows exported:', manifest.length);
  console.log('Backup folder:', backupDir);
}

main().catch(error => {
  console.error('BACKUP FAILED:', error.message);
  process.exitCode = 1;
});
