// SPDX-License-Identifier: AGPL-3.0-only
import { createHash, randomUUID } from "node:crypto"
import { LinuxNativeCustody } from "./native-runtime-custody.js"
import { NativeOwnerOrder, OwnerOrderHold, type OwnerOrderScope } from "./native-owner-order.js"
import { contextJSON } from "./native-context-codec.js"
import { exactJSON } from "./strict-json.js"
import { closedObject, nativeUnavailable, uuidPattern } from "./native-runtime-client.js"

const hash = (raw: string) => createHash("sha256").update(raw, "utf8").digest("hex")
const parse = (raw: string) => exactJSON(raw, nativeUnavailable)
const sessionPattern = /^ses_[A-Za-z0-9_-]{1,240}$/
const hex64 = /^[a-f0-9]{64}$/

/** Operational request to display this chat's existing launch-order panel, never a selection,
 * proposal mutation, launch grant or canonical command. Uses fixed per-session pointer keys in a
 * dedicated custody directory (sibling of owner-orders, like approval-delivery) so repeated open
 * requests never grow the file inventory. A shown token never re-opens on its own: after the owner
 * closes the panel it stays closed until an explicit new request publishes a fresh token. */
export class OrderOpenDelivery {
  constructor(private readonly custody: LinuxNativeCustody) {}

  private async putPointer(kind: string, sessionID: string, raw: string): Promise<void> {
    await this.custody.initialize()
    for (let attempt = 0; attempt < 3; attempt++) {
      const previous = await this.custody.read(kind, sessionID)
      if (previous === raw) return
      try {
        if (previous === undefined) await this.custody.retain(kind, sessionID, raw)
        else await this.custody.replace(kind, sessionID, hash(previous), raw)
      } catch {
        // Lost CAS race against a newer writer: re-read and retry bounded below.
      }
      if (await this.custody.read(kind, sessionID) === raw) return
    }
    nativeUnavailable()
  }

  private decodeCurrent(raw: string, sessionID: string) {
    const value = closedObject(parse(raw), ["formatVersion", "sessionID", "token", "proposalId", "proposalDigest"])
    if (value.formatVersion?.value !== "1" || value.sessionID !== sessionID ||
      typeof value.token !== "string" || !uuidPattern.test(value.token) ||
      typeof value.proposalId !== "string" || !uuidPattern.test(value.proposalId) ||
      typeof value.proposalDigest !== "string" || !hex64.test(value.proposalDigest)) nativeUnavailable()
    return { token: value.token, proposalId: value.proposalId, proposalDigest: value.proposalDigest }
  }

  private decodeShown(raw: string, sessionID: string): string {
    const value = closedObject(parse(raw), ["formatVersion", "sessionID", "token"])
    if (value.formatVersion?.value !== "1" || value.sessionID !== sessionID ||
      typeof value.token !== "string" || !uuidPattern.test(value.token)) nativeUnavailable()
    return value.token
  }

  async request(sessionID: string, proposalId: string, proposalDigest: string): Promise<{ state: "requested"; token: string }> {
    if (!sessionPattern.test(sessionID) || !uuidPattern.test(proposalId) || !hex64.test(proposalDigest)) nativeUnavailable()
    const token = randomUUID()
    const raw = contextJSON({ formatVersion: 1, sessionID, token, proposalId, proposalDigest })
    await this.putPointer("order-open-current", sessionID, raw)
    return { state: "requested", token }
  }

  async pending(sessionID: string): Promise<{ token: string; proposalId: string } | undefined> {
    if (!sessionPattern.test(sessionID)) nativeUnavailable()
    await this.custody.initialize()
    const raw = await this.custody.read("order-open-current", sessionID)
    if (raw === undefined) return undefined
    const current = this.decodeCurrent(raw, sessionID)
    const shown = await this.custody.read("order-open-shown", sessionID)
    if (shown !== undefined && this.decodeShown(shown, sessionID) === current.token) return undefined
    return { token: current.token, proposalId: current.proposalId }
  }

  async acknowledge(sessionID: string, token: string): Promise<void> {
    if (!sessionPattern.test(sessionID) || !uuidPattern.test(token)) nativeUnavailable()
    const raw = contextJSON({ formatVersion: 1, sessionID, token })
    await this.putPointer("order-open-shown", sessionID, raw)
  }
}

export interface LaunchOrderSummary {
  readonly proposalId: string | null
  readonly selected: boolean
  readonly selectedProposalId: string | null
  readonly taskCount: number
  readonly planId: string | null
}

/** Read-only summary of this chat's operational owner-order custody. Never mutates custody,
 * never calls a model and never treats a selected order as worker readiness or launch grant. */
export async function readLaunchOrderSummary(order: Pick<NativeOwnerOrder, "pending" | "current">): Promise<LaunchOrderSummary> {
  let pending: Awaited<ReturnType<NativeOwnerOrder["pending"]>> | undefined
  let current: Awaited<ReturnType<NativeOwnerOrder["current"]>> | undefined
  try { pending = await order.pending() } catch (error) { if (!(error instanceof OwnerOrderHold)) throw error }
  try { current = await order.current() } catch (error) { if (!(error instanceof OwnerOrderHold)) throw error }
  if (!pending && !current)
    return { proposalId: null, selected: false, selectedProposalId: null, taskCount: 0, planId: null }
  const selection = pending?.selection ?? current!.selection
  const planRef = JSON.parse(selection.planRefJSON) as { key?: { id?: unknown } }
  return {
    proposalId: selection.proposalId,
    selected: pending ? pending.selected : true,
    selectedProposalId: current?.selection.proposalId ?? null,
    taskCount: selection.tasks.length,
    planId: typeof planRef?.key?.id === "string" ? planRef.key.id : null,
  }
}

/** Resolve an owner-facing open target for this exact chat only: an exact proposalId retained by
 * this chat's NativeOwnerOrder scope (pending or current or earlier proposal) or the literal
 * "launch-order"/"owner-order" naming this chat's current order. Writes only an OrderOpenDelivery
 * open-intent; returns undefined when the target is not one of this chat's launch-order proposals. */
export async function openOrderPanelByTarget(
  orderCustody: LinuxNativeCustody,
  orderOpen: OrderOpenDelivery,
  scope: OwnerOrderScope,
  targetId: string,
): Promise<{ proposalId: string; selected: boolean } | undefined> {
  if (typeof targetId !== "string" || !targetId.length || targetId.length > 64) return undefined
  if (scope.sessionID.length === 0) nativeUnavailable()
  await orderCustody.initialize()
  const order = new NativeOwnerOrder(orderCustody, scope)
  const summary = await readLaunchOrderSummary(order)
  let proposalId: string | undefined
  if (targetId === "launch-order" || targetId === "owner-order") {
    proposalId = summary.proposalId ?? summary.selectedProposalId ?? undefined
    if (!proposalId) return undefined
  } else {
    if (!uuidPattern.test(targetId)) return undefined
    proposalId = targetId
  }
  const rawProposal = await orderCustody.read("owner-order-proposal", contextJSON([scope, proposalId]))
  if (rawProposal === undefined) return undefined
  const record = closedObject(parse(rawProposal), ["formatVersion", "scope", "selection"])
  if (record.formatVersion?.value !== "1" || contextJSON(record.scope) !== contextJSON(scope) ||
    record.selection?.proposalId !== proposalId) nativeUnavailable()
  const proposalDigest = hash(rawProposal)
  await orderOpen.request(scope.sessionID, proposalId, proposalDigest)
  return { proposalId, selected: summary.selectedProposalId === proposalId }
}

export function formatOrderOpenContent(result: { proposalId: string; selected: boolean }): string {
  return `Native launch-order panel: ${result.selected ? "order-already-selected" : "requested"} for existing proposal ${result.proposalId}.\n` +
    contextJSON({ kind: "launch-order", proposalId: result.proposalId, panelRequested: true, orderSelected: result.selected }) + "\n" +
    (result.selected
      ? "The owner has ALREADY selected this launch order; the choice is recorded. Do NOT ask the owner to choose again and do NOT say the choice is missing. " +
        "The panel only displays the recorded choice; no new choice was submitted and launch is still governed by canonical execution/deployment holds. " +
        "Inspect writhelm_recovery_status (launchOrder and dispatchFrontiers) for actual worker/dispatch blockers."
      : "No owner choice is recorded for this proposal yet. Await the owner's canonical choice in the native panel; never submit a choice yourself or create a duplicate proposal.")
}

export const ORDER_OPEN_UNKNOWN_TARGET_MESSAGE =
  "Writhelm open_approval: the given requestId is neither an approval request nor a launch-order proposal of this chat. " +
  "This is an identifier mismatch, NOT a native runtime outage. Use an exact approval requestId (from request_approval or review) " +
  "or this chat's exact launch-order proposalId from writhelm_request_launch_order or writhelm_recovery_status (or literal 'launch-order')."
