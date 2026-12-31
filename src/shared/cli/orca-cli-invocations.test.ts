import { describe, expect, it } from 'vitest'
import { orcaCliInvocations, runsOrcaOrchestrationWait } from './orca-cli-invocations'
import { parseOrcaBrowserCommand } from '../browser/automation/orca-browser-cli-commands'

describe('orcaCliInvocations and runsOrcaOrchestrationWait', () => {
  it('keeps shell redirections (2>&1, &>) inside the same command segment and excludes redirection operands', () => {
    expect(runsOrcaOrchestrationWait('kairo orchestration check 2>&1 --wait')).toBe(true)
    expect(runsOrcaOrchestrationWait('kairo orchestration check &>out.log --wait')).toBe(true)
    expect(runsOrcaOrchestrationWait('kairo orchestration check >"out.log" --wait')).toBe(true)
    expect(runsOrcaOrchestrationWait('kairo >out".log" orchestration check --wait')).toBe(true)
    expect(runsOrcaOrchestrationWait('kairo orchestration check &> --wait')).toBe(false)
    expect(runsOrcaOrchestrationWait('kairo orchestration check > --wait')).toBe(false)
    expect(runsOrcaOrchestrationWait('kairo orchestration check 2>&1 | tee log.txt --wait')).toBe(
      false
    )
    expect(runsOrcaOrchestrationWait('kairo orchestration check --wait 2>&1 | tee log.txt')).toBe(
      true
    )
    expect(parseOrcaBrowserCommand('kairo browser click 2>&1 --page p1')?.pageId).toBe('p1')
  })

  it('preserves quoted and escaped redirection-like arguments', () => {
    expect(parseOrcaBrowserCommand('kairo type --input ">" --page p1')?.pageId).toBe('p1')
    expect(parseOrcaBrowserCommand("kairo type --input '>' --page p1")?.pageId).toBe('p1')
    expect(orcaCliInvocations('kairo type --input ">" --page p1')).toEqual([
      ['type', '--input', '>', '--page', 'p1']
    ])
    expect(orcaCliInvocations('kairo type --input \\> --page p1')).toEqual([
      ['type', '--input', '>', '--page', 'p1']
    ])
    expect(orcaCliInvocations('kairo type --input ">out.log" --page p1')).toEqual([
      ['type', '--input', '>out.log', '--page', 'p1']
    ])
    expect(orcaCliInvocations('kairo type --input \\>out.log --page p1')).toEqual([
      ['type', '--input', '>out.log', '--page', 'p1']
    ])
  })

  it('respects backslash-escaped quotes, backslashes, and escaped redirection characters', () => {
    expect(runsOrcaOrchestrationWait('echo "say \\" ; kairo orchestration check --wait"')).toBe(
      false
    )
    expect(runsOrcaOrchestrationWait('echo "dir\\\\" && kairo orchestration check --wait')).toBe(
      true
    )
    expect(runsOrcaOrchestrationWait("echo 'dir\\' && kairo orchestration check --wait")).toBe(true)
    expect(runsOrcaOrchestrationWait('echo foo\\;kairo orchestration check --wait')).toBe(false)
    expect(runsOrcaOrchestrationWait('echo \\>& kairo orchestration check --wait')).toBe(true)
  })

  it('preserves Windows executable paths without corrupting backslashes', () => {
    expect(orcaCliInvocations('C:\\Users\\dev\\kairo.exe orchestration check --wait')).toEqual([
      ['orchestration', 'check', '--wait']
    ])
  })

  it('ignores shell comments while keeping subsequent lines and non-comment # tokens', () => {
    expect(runsOrcaOrchestrationWait('kairo orchestration check # --wait')).toBe(false)
    expect(runsOrcaOrchestrationWait('# fallback; kairo orchestration check --wait')).toBe(false)
    expect(runsOrcaOrchestrationWait('kairo orchestration check > # --wait')).toBe(false)
    expect(
      runsOrcaOrchestrationWait("# Wait for the worker's result\nkairo orchestration check --wait")
    ).toBe(true)
    expect(
      orcaCliInvocations(
        'kairo orchestration check # note\r\nkairo browser open https://example.com#section'
      )
    ).toEqual([
      ['orchestration', 'check'],
      ['browser', 'open', 'https://example.com#section']
    ])
    expect(orcaCliInvocations('kairo type --input "# --wait" --title \'# --wait\' \\#bar')).toEqual(
      [['type', '--input', '# --wait', '--title', '# --wait', '#bar']]
    )
  })
})
