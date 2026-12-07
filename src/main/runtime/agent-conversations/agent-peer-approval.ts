// Human confirmation gate and anti-loop rate limiter for agent-to-agent messages.
// Keeps runtime code decoupled from Electron by accepting an injected decider callback.

import type {
  AgentSecretDecision,
  AgentSecretPrompt
} from '../../agent-secrets/agent-secret-caller'

export type AgentPeerApprovalDecider = (prompt: AgentSecretPrompt) => Promise<AgentSecretDecision>

export type AgentPeerApprovalPromptInput = Readonly<{
  senderLabel: string
  senderAddress: string
  senderWorkspace?: string | null
  targetLabel: string
  targetAddress: string
  targetWorkspace?: string | null
  reasons: readonly string[]
  messagePreview: string
}>

const MAX_PREVIEW_CHARS = 320
const RATE_WINDOW_MS = 120_000
const RATE_MAX_MESSAGES_PER_PAIR = 6

let approvalDecider: AgentPeerApprovalDecider | null = null

export function setAgentPeerApprovalDecider(next: AgentPeerApprovalDecider | null): void {
  approvalDecider = next
}

export function getAgentPeerApprovalDecider(): AgentPeerApprovalDecider | null {
  return approvalDecider
}

function truncatePreview(text: string): string {
  const normalized = text.replace(/\r\n/g, '\n').trim()
  if (normalized.length <= MAX_PREVIEW_CHARS) {
    return normalized
  }
  return `${normalized.slice(0, MAX_PREVIEW_CHARS - 1)}…`
}

export function buildAgentPeerApprovalPrompt(
  input: AgentPeerApprovalPromptInput
): AgentSecretPrompt {
  const fromText = input.senderWorkspace
    ? `${input.senderLabel} (${input.senderWorkspace})`
    : `${input.senderLabel} (${input.senderAddress})`
  const toText = input.targetWorkspace
    ? `${input.targetLabel} (${input.targetWorkspace})`
    : `${input.targetLabel} (${input.targetAddress})`
  const reasonLines = input.reasons.map((reason) => `• ${reason}`)
  return {
    touchIdReason: null,
    dialog: {
      type: 'question',
      title: 'Allow agent-to-agent message?',
      message: `${fromText} wants to send a restricted message to ${toText}.`,
      detail: [
        'Why confirmation is required:',
        ...reasonLines,
        '',
        'Message preview:',
        truncatePreview(input.messagePreview),
        '',
        'If allowed, the receiving agent still sees this as a peer request (not direct human authorization).'
      ].join('\n'),
      buttons: ['Deny', 'Allow'],
      defaultId: 0,
      cancelId: 0,
      noLink: true
    }
  }
}

export async function requestAgentPeerApproval(
  input: AgentPeerApprovalPromptInput
): Promise<AgentSecretDecision> {
  if (!approvalDecider) {
    return { allowed: false, reason: 'unavailable' }
  }
  return approvalDecider(buildAgentPeerApprovalPrompt(input))
}

/** Sliding-window counter per (sender → target) pair to catch agent-to-agent loops. */
const pairHistory = new Map<string, number[]>()

export function isPeerMessageRateExceeded(
  senderKey: string,
  targetKey: string,
  now = Date.now()
): boolean {
  const key = `${senderKey}=>${targetKey}`
  const cutoff = now - RATE_WINDOW_MS
  const recent = (pairHistory.get(key) ?? []).filter((ts) => ts >= cutoff)
  if (recent.length === 0) {
    pairHistory.delete(key)
    return false
  }
  pairHistory.set(key, recent)
  return recent.length >= RATE_MAX_MESSAGES_PER_PAIR
}

export function recordPeerMessageDelivery(
  senderKey: string,
  targetKey: string,
  now = Date.now()
): void {
  const key = `${senderKey}=>${targetKey}`
  const cutoff = now - RATE_WINDOW_MS
  const recent = (pairHistory.get(key) ?? []).filter((ts) => ts >= cutoff)
  recent.push(now)
  pairHistory.set(key, recent)
}

export function resetPeerMessageRateHistory(): void {
  pairHistory.clear()
}
