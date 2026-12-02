import { formatBrowserActionEffects } from '../browser/browser-format'
import { prepareComputerCliJsonResult } from '../computer/computer-format'
import { redactMiotsuSecretsDeep } from '../../shared/miotsu/miotsu-secret-redaction'
import type { RuntimeRpcSuccess } from '../../shared/remote-runtime/rpc/runtime-rpc-envelope'

export function printResult<TResult>(
  response: RuntimeRpcSuccess<TResult>,
  json: boolean,
  formatter: (value: TResult) => string,
  redactMiotsuSecrets = false
): void {
  if (json) {
    const value = prepareComputerCliJsonResult(response)
    console.log(
      JSON.stringify(redactMiotsuSecrets ? redactMiotsuSecretsDeep(value) : value, null, 2)
    )
    return
  }
  console.log(formatter(response.result) + formatBrowserActionEffects(response.result))
}

export function printMiotsuResult<TResult>(
  response: RuntimeRpcSuccess<TResult>,
  json: boolean,
  formatter: (value: TResult) => string
): void {
  printResult(response, json, formatter, true)
}
