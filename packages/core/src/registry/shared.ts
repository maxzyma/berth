import type { LiveSession } from '../tmux/client.js';

/** The agent session a Berth session is bound to, as one key; undefined when unbound. */
export function agentSessionKey(agent: string | undefined, agentSessionId: string | undefined): string | undefined {
  return agent && agent !== 'shell' && agentSessionId ? `${agent}\u0000${agentSessionId}` : undefined;
}

export const sharedAgentSessionIssue = (keeper: string) =>
  `This agent session is also open in ${keeper}, which keeps it. Two processes writing one agent session can lose messages: close one, or branch in one of them.`;

const byName = new Intl.Collator('en', { numeric: true });

/**
 * Live Berth sessions bound to the same agent session (spec §4.2): for each
 * member, the session that keeps it (whose binding changed to it last) and the others.
 */
export function sharedAgentSessions(live: readonly LiveSession[]): Map<string, { keeper: string; with: string[] }> {
  const groups = new Map<string, LiveSession[]>();
  for (const session of live) {
    const key = agentSessionKey(session.meta.agent, session.meta.agentSessionId);
    if (key) groups.set(key, [...(groups.get(key) ?? []), session]);
  }
  const shared = new Map<string, { keeper: string; with: string[] }>();
  for (const members of groups.values()) {
    if (members.length < 2) continue;
    const [keeper] = [...members].sort((a, b) => (b.meta.boundAt ?? '').localeCompare(a.meta.boundAt ?? '') || byName.compare(a.name, b.name));
    for (const member of members) {
      shared.set(member.name, { keeper: keeper.name, with: members.filter((other) => other !== member).map((other) => other.name) });
    }
  }
  return shared;
}
