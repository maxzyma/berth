import { ROW_FINDING_CODES, type Finding, type SessionRow } from '@berthdev/berth';

export interface RecoveryCheckItem {
  label: string;
  detail: string;
  action?: 'inspect' | 'hooks' | 'profile' | 'options' | 'folder';
}

/** Explain readiness without changing binding or attempting recovery. */
export function recoveryCheckItems(row: SessionRow, findings: Finding[]): RecoveryCheckItem[] {
  const items: RecoveryCheckItem[] = [];
  if (row.bindingIssue) items.push({ label: 'Binding needs verification',
    detail: `${row.bindingIssue} ${row.live ? 'Open the existing terminal to inspect the agent session. A verified agent event must confirm its identity; checking alone cannot clear this.' : 'Keep the saved ID. Verify this agent session in the agent session picker before resuming; do not substitute the latest agent session.'}`,
    ...(row.live ? { action: 'inspect' as const } : {}) });
  if (!row.agentSessionId) items.push({ label: 'Agent session not bound', detail: 'Automatic recovery has no exact agent session ID. Inspect the agent session picker; a verified start event must establish the binding.', ...(row.live ? { action: 'inspect' as const } : {}) });
  if (!row.profile) items.push({ label: 'Agent profile unknown', detail: row.live ? 'A verified start hook must report the active profile. Do not guess it from the default profile.' : 'Choose the profile that contains the saved agent session.', ...(row.live ? {} : { action: 'profile' as const }) });
  if (row.hooks === 'missing' || row.hooks === 'broken') items.push({ label: 'Repair agent hooks', detail: row.profile ? 'Install hooks in this session’s verified profile. Installation does not itself verify the agent session.' : 'The active agent profile must be identified before its hooks can be repaired.', ...(row.profile ? { action: 'hooks' as const } : {}) });
  else if (row.hooks === 'unknown') items.push({ label: 'Hook status unknown', detail: 'Hook delivery has not been verified for this profile. Inspect the agent hook configuration.' });
  if (row.recoveryOptionsRequired) items.push({ label: 'Review recovery options', detail: row.live ? 'Saved launch options need verification. Review Recovery Options is available after this session stops; leave the running agent intact.' : 'Review the saved launch options before resuming.', ...(!row.live ? { action: 'options' as const } : {}) });
  if (row.recovery && row.recovery !== 'confirmed') items.push({ label: `Recovery ${row.recovery}`, detail: row.recoveryDetail || 'Inspect the previous recovery attempt.', ...(row.live ? { action: 'inspect' as const } : {}) });
  const relevant = findings.filter(finding => (!finding.session || finding.session === row.name) && !ROW_FINDING_CODES.has(finding.code));
  for (const finding of relevant) {
    items.push({ label: finding.severity === 'info' ? 'Compatibility information' : 'Setup requires attention', detail: finding.problem,
      ...(finding.code === 'cwd-missing' && !row.live ? { action: 'folder' as const } : {}) });
  }
  if (!items.length) items.push({ label: 'No known recovery blockers', detail: 'The agent session and profile are recorded. Actual recovery is confirmed only when the agent resumes that exact agent session.' });
  return items;
}
