import { BuffClaudeCode } from "@opencode/schema/buff-claude-code"
import { createMemo } from "solid-js"
import { useData } from "../context/data"
import { hasConnectedProvider } from "../util/connected-provider"

export function useConnected() {
  const data = useData()
  return createMemo(
    () =>
      hasConnectedProvider(data.location.integration.list() ?? []) ||
      // Buff (#1174): Claude Code has no key to connect — its models are there while it is installed.
      (data.location.model.list() ?? []).some((model) => model.providerID === BuffClaudeCode.PROVIDER),
  )
}
