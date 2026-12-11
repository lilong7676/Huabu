// Copyright (c) Microsoft Corporation.
// Licensed under the MIT license.

/**
 * The one command an Agent node runs to submit a reply draft. In full mode a
 * draft goes out as the user, so the user lets exactly this executable skip
 * their agent's permission checks (docs/architecture/inbox.md). It takes only
 * a conversation id and `--hold`, reads the text from stdin and posts it to
 * the local Inbox, nowhere else. It lives outside every workspace, so agents
 * cannot rewrite it without a checked write, and each start rewrites it.
 */

import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

export const DRAFT_SCRIPT = join(
  homedir(),
  '.huabu',
  'bin',
  'huabu-inbox-draft',
);

const SCRIPT = `#!/bin/bash
# Written by Huabu Inbox on every start; edits are overwritten.
# Submit a reply draft for an Inbox conversation, text on stdin:
#   huabu-inbox-draft <conversation-id> [--hold] <<'EOF'
#   reply text
#   EOF
set -euo pipefail
usage() { echo "usage: huabu-inbox-draft <conversation-id> [--hold] <<'EOF' ... EOF" >&2; exit 2; }
[ $# -ge 1 ] && [ $# -le 2 ] || usage
[[ "$1" =~ ^slack:[A-Z0-9]+(:[0-9]+\\.[0-9]+)?$ ]] || usage
hold=""
if [ $# -eq 2 ]; then [ "$2" = "--hold" ] || usage; hold="&hold=1"; fi
base="\${HUABU_RFS_URL%%/api/rfs*}"
[[ "$base" =~ ^http://(127\\.0\\.0\\.1|localhost):[0-9]+$ ]] || { echo "huabu-inbox-draft: not inside a local Huabu agent" >&2; exit 2; }
[ -n "\${HUABU_RFS_TOKEN:-}" ] && [ -n "\${HUABU_THREAD_ID:-}" ] || { echo "huabu-inbox-draft: not inside a Huabu agent" >&2; exit 2; }
exec curl -sS -X POST "$base/api/inbox/agent/draft?conversation=$1$hold" \\
  -H "Authorization: Bearer $HUABU_RFS_TOKEN" \\
  -H "X-Huabu-Host-Thread-Id: $HUABU_THREAD_ID" \\
  -H "Content-Type: text/plain; charset=utf-8" \\
  --data-binary @-
`;

export async function installDraftScript(): Promise<void> {
  const current = await readFile(DRAFT_SCRIPT, 'utf8').catch(() => null);
  if (current !== SCRIPT) {
    await mkdir(dirname(DRAFT_SCRIPT), { recursive: true });
    await writeFile(DRAFT_SCRIPT, SCRIPT, { mode: 0o755 });
  }
  await chmod(DRAFT_SCRIPT, 0o755);
}

/** How a node submits a draft, for its prompt. */
export function draftCommand(conversation: string, hold = false): string {
  return [
    `${DRAFT_SCRIPT} ${conversation}${hold ? ' --hold' : ''} <<'EOF'`,
    '<回复正文，原样>',
    'EOF',
  ].join('\n');
}
