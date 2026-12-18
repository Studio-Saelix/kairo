import { formatBrowserActionEffects } from '../browser/browser-format'
import { saveComputerCliScreenshot } from '../computer/computer-format'
import { redactMiotsuSecretsDeep } from '../../shared/miotsu/miotsu-secret-redaction'
import type { RuntimeRpcSuccess } from '../../shared/remote-runtime/rpc/runtime-rpc-envelope'

export function printResult<TResult>(
  response: RuntimeRpcSuccess<TResult>,
  json: boolean,
  formatter: (value: TResult) => string,
  redactMiotsuSecrets = false
): void {
  // Why: pretty output named a captured screenshot's size and dropped the image, so nothing could open it (#67862).
  const saved = saveComputerCliScreenshot(response)
  if (json) {
    console.log(
      JSON.stringify(redactMiotsuSecrets ? redactMiotsuSecretsDeep(saved) : saved, null, 2)
    )
    return
  }
  console.log(formatter(saved.result) + formatBrowserActionEffects(saved.result))
}

export function printMiotsuResult<TResult>(
  response: RuntimeRpcSuccess<TResult>,
  json: boolean,
  formatter: (value: TResult) => string
): void {
  printResult(response, json, formatter, true)
}
