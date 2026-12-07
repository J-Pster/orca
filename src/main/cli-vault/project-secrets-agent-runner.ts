/**
 * Sealed project secrets runner (`orca secrets list` & `orca secrets run`):
 * Lets agents discover which project secrets exist (never their values) and run approved commands
 * with those secrets injected in memory by Orca main — replacing plaintext `.env` files while
 * keeping secret values out of agent environments and transcripts.
 */
import { spawnProcess } from '@orca/process-host'
import { scrubApiKeyBytes } from '../../shared/api-keys/api-key-scrub'
import { formatCliCommandForApproval } from '../../shared/cli-vault/cli-vault-policy'
import {
  CLI_VAULT_DEFAULT_TIMEOUT_MS,
  CLI_VAULT_MAX_OUTPUT_BYTES,
  CLI_VAULT_MAX_TIMEOUT_MS
} from '../../shared/cli-vault/cli-vault-types'
import {
  redactKnownSecretValues,
  rememberKnownSecretValue
} from '../../shared/observability/known-secret-values'
import type {
  ProjectSecretAgentItem,
  ProjectSecretsListResult,
  ProjectSecretsRunResult
} from '../../shared/cli-vault/project-secrets-agent-types'
export type { ProjectSecretAgentItem, ProjectSecretsListResult, ProjectSecretsRunResult }
import { getHostProjectSecretBindingStore } from '../credentials/project-secrets/host-project-secret-binding-store'
import { mergeSecretDeclarations } from '../credentials/project-secrets/project-runtime-secret-env'
import { decideAgentSecretUse } from '../agent-secrets/agent-secret-approval'
import type { AgentSecretDecision, AgentSecretPrompt } from '../agent-secrets/agent-secret-caller'
import {
  newSealedAuditUseId,
  recordBeforeUse,
  SEALED_AUDIT_STARTED
} from '../agent-secrets/sealed-audit-log'
import type { Project } from '../../shared/project/project-types'
import { browserPasswordAgentAuditCaller } from '../browser-passwords/browser-password-agent-access-rule'
import { cliVaultAuditLog } from './cli-vault-audit-log'
import type { CliVaultAgentCaller } from './cli-vault-runner'

const PAIRED_DETAIL =
  'Project secret execution works only on this computer, not through a paired or remote Orca.'

function resolveProject(projects: readonly Project[], projectId?: string, repoId?: string) {
  if (projectId) {
    return projects.find((p) => p.id === projectId) ?? null
  }
  if (repoId) {
    return (
      projects.find(
        (p) => p.id === `repo:${repoId}` || p.members?.some((m) => m.repoId === repoId)
      ) ?? null
    )
  }
  return projects.length === 1 ? projects[0]! : null
}

export async function listProjectSecretsForAgent(
  projects: readonly Project[],
  caller: Pick<CliVaultAgentCaller, 'pairedDeviceId'>,
  params: { projectId?: string; repoId?: string }
): Promise<ProjectSecretsListResult> {
  if (caller.pairedDeviceId !== undefined) {
    return { status: 'denied', detail: PAIRED_DETAIL }
  }
  const project = resolveProject(projects, params.projectId, params.repoId)
  if (!project) {
    return {
      status: 'no_project',
      detail: 'Could not identify the project. Pass `--project <id>`.'
    }
  }
  const declarations = mergeSecretDeclarations(project.config?.secretDeclarations, undefined)
  const bindings = await getHostProjectSecretBindingStore().listSummaries(project.id)
  const boundNames = new Set(bindings.map((b) => b.name))
  return {
    status: 'ok',
    projectId: project.id,
    projectName: project.displayName,
    secrets: declarations.map((decl) => ({
      name: decl.name,
      ...(decl.description ? { description: decl.description } : {}),
      required: Boolean(decl.required),
      agentExposure: decl.agentExposure ?? 'direct',
      bound: boundNames.has(decl.name)
    }))
  }
}

export async function runWithProjectSecretsForAgent(
  projects: readonly Project[],
  caller: CliVaultAgentCaller,
  params: {
    projectId?: string
    repoId?: string
    secretNames?: string[]
    command: string[]
    cwd: string
    timeoutMs?: number
  },
  overrides?: {
    decide?: (prompt: AgentSecretPrompt) => Promise<AgentSecretDecision>
  }
): Promise<ProjectSecretsRunResult> {
  if (caller.pairedDeviceId !== undefined) {
    return { status: 'denied', detail: PAIRED_DETAIL }
  }
  const project = resolveProject(projects, params.projectId, params.repoId)
  if (!project) {
    return {
      status: 'no_project',
      detail: 'Could not identify the project. Pass `--project <id>`.'
    }
  }
  const declarations = mergeSecretDeclarations(project.config?.secretDeclarations, undefined)
  const requestedSet =
    params.secretNames && params.secretNames.length > 0 ? new Set(params.secretNames) : null
  const selected = requestedSet
    ? declarations.filter((d) => requestedSet.has(d.name))
    : declarations

  if (selected.length === 0) {
    return {
      status: 'missing_secrets',
      detail:
        'No matching project secrets are declared. Configure them in Project Settings > Secrets & environment.'
    }
  }

  const audited = browserPasswordAgentAuditCaller(caller.rpc, caller.agentSessionId, caller.bot)
  const decide = overrides?.decide ?? decideAgentSecretUse
  const cmdDisplay = formatCliCommandForApproval(params.command[0]!, params.command.slice(1))
  const secretNamesList = selected.map((s) => s.name)

  const decision = await decide({
    touchIdReason: null,
    dialog: {
      type: 'question',
      title: `Run command with ${project.displayName} secrets?`,
      message: `An agent wants to run a command with ${secretNamesList.length} sealed project secret(s).`,
      detail: [
        `Project: ${project.displayName}`,
        `Secrets: ${secretNamesList.join(', ')}`,
        `Command: ${cmdDisplay}`,
        '',
        'Secrets are injected only into this child process in memory (never written to .env) and scrubbed from stdout/stderr.'
      ].join('\n'),
      buttons: ['Deny', 'Allow'],
      defaultId: 0,
      cancelId: 0,
      noLink: true
    }
  })

  const audit = cliVaultAuditLog()
  if (!decision.allowed) {
    await audit.append({
      at: Date.now(),
      entryId: project.id,
      profileName: `project:${project.displayName}`,
      provider: 'unknown',
      caller: audited,
      action: 'cli-run',
      classification: 'mutating',
      commandSummary: `${params.command[0]} (${secretNamesList.join(',')})`.slice(0, 128),
      approval: 'declined',
      result: 'denied'
    })
    return {
      status: 'denied',
      detail: 'The user declined running this command with project secrets.'
    }
  }

  const useId = newSealedAuditUseId()
  const baseAudit = {
    at: Date.now(),
    entryId: project.id,
    profileName: `project:${project.displayName}`,
    provider: 'unknown' as const,
    caller: audited,
    action: 'cli-run' as const,
    classification: 'mutating' as const,
    commandSummary: `${params.command[0]} (${secretNamesList.join(',')})`.slice(0, 128),
    approval: decision.via,
    useId
  }

  const recorded = await recordBeforeUse(
    (line) => audit.append(line),
    [{ ...baseAudit, result: SEALED_AUDIT_STARTED }],
    async (): Promise<ProjectSecretsRunResult> => {
      const resolved = await getHostProjectSecretBindingStore().resolveEnv({
        projectId: project.id,
        declarations: selected,
        connectors: project.config?.secretConnectors,
        stage: 'runtime'
      })
      const secretValues = Object.values(resolved.resolvedEnv)
      for (const value of secretValues) {
        rememberKnownSecretValue(value)
      }
      const timeoutMs = Math.min(
        Math.max(params.timeoutMs ?? CLI_VAULT_DEFAULT_TIMEOUT_MS, 5_000),
        CLI_VAULT_MAX_TIMEOUT_MS
      )

      return new Promise((resolve) => {
        const stdoutChunks: Buffer[] = []
        const stderrChunks: Buffer[] = []
        let totalBytes = 0
        let truncated = false
        let settled = false

        const child = spawnProcess({
          program: params.command[0]!,
          args: params.command.slice(1),
          cwd: params.cwd,
          env: { ...process.env, ...project.config?.envVars, ...resolved.resolvedEnv },
          stdio: ['ignore', 'pipe', 'pipe']
        })

        const finish = (outcome: ProjectSecretsRunResult): void => {
          if (settled) {
            return
          }
          settled = true
          clearTimeout(timer)
          resolve(outcome)
        }

        const timer = setTimeout(() => {
          try {
            child.kill('SIGTERM')
          } catch {
            // Ignore.
          }
          finish({
            status: 'timeout',
            detail: `Command timed out after ${Math.round(timeoutMs / 1000)}s.`
          })
        }, timeoutMs)

        const collect = (target: Buffer[], chunk: Buffer): void => {
          if (totalBytes >= CLI_VAULT_MAX_OUTPUT_BYTES) {
            truncated = true
            return
          }
          const remaining = CLI_VAULT_MAX_OUTPUT_BYTES - totalBytes
          if (chunk.byteLength > remaining) {
            target.push(chunk.subarray(0, remaining))
            totalBytes += remaining
            truncated = true
            return
          }
          target.push(chunk)
          totalBytes += chunk.byteLength
        }

        child.stdout?.on('data', (chunk: Buffer) => collect(stdoutChunks, Buffer.from(chunk)))
        child.stderr?.on('data', (chunk: Buffer) => collect(stderrChunks, Buffer.from(chunk)))
        child.on('error', (error: NodeJS.ErrnoException) => {
          finish({
            status: 'failed',
            detail: `Could not start "${params.command[0]}" (${error.code ?? 'error'}).`
          })
        })
        child.on('close', (code) => {
          const outText = redactKnownSecretValues(
            scrubApiKeyBytes(Buffer.concat(stdoutChunks), secretValues).toString('utf8')
          )
          const errText = redactKnownSecretValues(
            scrubApiKeyBytes(Buffer.concat(stderrChunks), secretValues).toString('utf8')
          )
          finish({
            status: 'ok',
            exitCode: code ?? 1,
            stdout: outText,
            stderr: errText,
            truncated,
            injectedNames: Object.keys(resolved.resolvedEnv)
          })
        })
      })
    }
  )

  if (!recorded.recorded) {
    return {
      status: 'failed',
      detail: 'Orca could not write the sealed audit record, so the command did not run.'
    }
  }
  await audit.append({
    ...baseAudit,
    at: Date.now(),
    result:
      recorded.value.status === 'ok' ? `exit:${recorded.value.exitCode}` : recorded.value.status
  })
  return recorded.value
}
