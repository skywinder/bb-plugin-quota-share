import { Hub } from './store.mjs'
import { HubError } from './model.mjs'

process.umask(0o077)
const [cmd, ...args] = process.argv.slice(2)
const usage = `node cli.mjs plan <pool> '<json>'
node cli.mjs invite <member> <device>
node cli.mjs rotate <member> <device>
node cli.mjs revoke <member> <device>
node cli.mjs status
node cli.mjs diagnostics [hours]
node cli.mjs rebalance <pool> <window> <end-ms> <member>
node cli.mjs cancel <pool> <window> <end-ms> <member>`
function run(hub) {
  if (cmd === 'plan' && args.length === 2) {
    hub.plan(args[0], JSON.parse(args[1]))
    return 'Plan saved. Current allocations remain in effect until reset.'
  }
  if (cmd === 'status' && args.length === 0) return JSON.stringify(hub.status(), null, 2)
  if (cmd === 'diagnostics' && args.length <= 1) {
    const hours = Number(args[0] ?? 1)
    if (Number.isInteger(hours) && hours >= 1 && hours <= 168) return JSON.stringify(hub.diagnostics(hours), null, 2)
  }
  if (cmd === 'invite' && args.length === 2) return hub.invite(...args)
  if (cmd === 'rotate' && args.length === 2) return hub.rotate(...args)
  if (cmd === 'revoke' && args.length === 2) {
    hub.revoke(...args)
    return 'Device revoked.'
  }
  if ((cmd === 'rebalance' || cmd === 'cancel') && args.length === 4) {
    const [pool, window, end, member] = args
    const result = hub.rebalance({pool, window, end: Number(end)}, member, cmd === 'cancel')
    return JSON.stringify(result, null, 2)
  }
  throw new HubError(usage)
}

let hub
try {
  hub = new Hub()
  console.log(run(hub))
} catch (error) {
  const message = error instanceof HubError ? error.message
    : error instanceof SyntaxError ? 'Invalid plan JSON.' : 'Hub storage error.'
  console.error(message)
  process.exitCode = 1
} finally {
  hub?.close()
}
