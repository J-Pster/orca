import { describe, expect, it } from 'vitest'
import { classifyCliCommand, escapeForApprovalDisplay } from './cli-vault-policy'
import { extractSecretsFromCredentialBytes } from './cli-vault-secret-extract'
import {
  buildBubblewrapSandboxCommand,
  buildSeatbeltProfile
} from '../agent-secrets/agent-secret-sandbox'

describe('cli-vault security policy', () => {
  it('blocks secret-exfiltration commands and debug flags across every provider', () => {
    const blocked: [Parameters<typeof classifyCliCommand>[0], string[]][] = [
      ['aws', ['secretsmanager', 'get-secret-value', '--secret-id', 'prod/db']],
      ['aws', ['ssm', 'get-parameter', '--name', '/prod/key', '--with-decryption']],
      ['aws', ['configure', 'export-credentials']],
      ['aws', ['sts', 'get-caller-identity', '--debug']],
      ['gh', ['auth', 'token']],
      ['gh', ['auth', 'status', '--show-token']],
      ['gh', ['secret', 'list']],
      ['gcloud', ['auth', 'print-access-token']],
      ['gcloud', ['secrets', 'versions', 'access', 'latest', '--secret=prod']],
      ['gcloud', ['projects', 'describe', 'bidder-462016', '--verbosity=debug']],
      ['sentry', ['auth', 'token']],
      ['sentry', ['auth', 'status', '--show-token']],
      ['sentry', ['issue', 'list', '--log-level', 'trace']],
      ['twilio', ['profiles:list']],
      ['twilio', ['api:core:messages:list', '-l', 'debug']],
      ['stripe', ['config', '--list']]
    ]

    for (const [provider, args] of blocked) {
      expect(classifyCliCommand(provider, args).kind, `${provider} ${args.join(' ')}`).toBe(
        'denied'
      )
    }
  })

  it('distinguishes verified read-only commands from mutating commands', () => {
    expect(classifyCliCommand('aws', ['sts', 'get-caller-identity']).kind).toBe('readonly')
    expect(
      classifyCliCommand('aws', ['ecs', 'describe-services', '--profile', 'BidChexProduction']).kind
    ).toBe('readonly')
    expect(
      classifyCliCommand('aws', ['ecs', 'update-service', '--force-new-deployment']).kind
    ).toBe('mutating')

    expect(classifyCliCommand('gh', ['pr', 'view', '55986']).kind).toBe('readonly')
    expect(classifyCliCommand('gh', ['api', 'repos/stablyai/orca/issues/55985']).kind).toBe(
      'readonly'
    )
    expect(
      classifyCliCommand('gh', ['api', 'repos/stablyai/orca/issues', '-X', 'POST', '-f', 'title=x'])
        .kind
    ).toBe('mutating')
    expect(classifyCliCommand('gh', ['pr', 'merge', '123']).kind).toBe('mutating')

    expect(classifyCliCommand('gcloud', ['projects', 'describe', 'bidder-462016']).kind).toBe(
      'readonly'
    )
    expect(
      classifyCliCommand('gcloud', ['services', 'enable', 'walletobjects.googleapis.com']).kind
    ).toBe('mutating')

    expect(classifyCliCommand('sentry', ['issue', 'list', 'bidchex/bidchex-backend']).kind).toBe(
      'readonly'
    )
    expect(classifyCliCommand('sentry', ['project', 'delete', 'bidchex/test']).kind).toBe(
      'mutating'
    )

    expect(classifyCliCommand('twilio', ['debugger:logs:list']).kind).toBe('readonly')
    expect(classifyCliCommand('twilio', ['api:core:messages:create', '--to', '+1555']).kind).toBe(
      'mutating'
    )
  })

  it('escapes newlines and control characters for unambiguous approval prompts', () => {
    expect(escapeForApprovalDisplay('ok\nfake\\u000a')).toBe('ok\\u000afake\\\\u000a')
  })

  it('extracts raw secrets from JSON, YAML, TOML, and binary SQLite credential bundles', () => {
    const twilioJson = Buffer.from(
      JSON.stringify({
        profiles: {
          ExampleProfile: {
            accountSid: 'AC' + '0'.repeat(32),
            apiKey: 'SK' + '0'.repeat(32),
            apiSecret: 'super-secret-twilio-value-123456'
          }
        }
      })
    )
    const extractedTwilio = extractSecretsFromCredentialBytes(twilioJson)
    expect(extractedTwilio).toContain('super-secret-twilio-value-123456')
    expect(extractedTwilio).toContain('SK' + '0'.repeat(32))

    const ghYaml = Buffer.from(
      'github.com:\n    oauth_token: gho_AbCdEfGhIjKlMnOpQrStUvWxYz123456\n'
    )
    expect(extractSecretsFromCredentialBytes(ghYaml)).toContain(
      'gho_AbCdEfGhIjKlMnOpQrStUvWxYz123456'
    )

    const binarySqlite = Buffer.concat([
      Buffer.from([0x00, 0x01, 0xff]),
      Buffer.from('sntrys_abcdef1234567890ABCDEF1234567890'),
      Buffer.from([0x00])
    ])
    expect(extractSecretsFromCredentialBytes(binarySqlite)).toContain(
      'sntrys_abcdef1234567890ABCDEF1234567890'
    )
  })

  it('builds Linux Bubblewrap and macOS Seatbelt commands hiding every credential path', () => {
    const bwrap = buildBubblewrapSandboxCommand(
      ['claude', '--print'],
      ['/home/alice/.aws', '/home/alice/.twilio-cli']
    )
    expect(bwrap.program).toBe('bwrap')
    expect(bwrap.args).toEqual([
      '--dev-bind',
      '/',
      '/',
      '--unshare-pid',
      '--proc',
      '/proc',
      '--die-with-parent',
      '--tmpfs',
      '/home/alice/.aws',
      '--tmpfs',
      '/home/alice/.twilio-cli',
      '--',
      'claude',
      '--print'
    ])

    const seatbelt = buildSeatbeltProfile(['/Users/alice/.aws', '/Users/alice/dir "quoted"'])
    expect(seatbelt).toContain('(deny file-read* (subpath "/Users/alice/.aws"))')
    expect(seatbelt).toContain('(deny file-read* (subpath "/Users/alice/dir \\"quoted\\""))')
  })
})
