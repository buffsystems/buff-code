// Buff (#1138): предложение для окна, консоли и телефона и ответы на него. Ответ один на машину и
// один на проект Buff Code (все его рабочие деревья делят номер). Предложение открывается само,
// только пока ответа нет и есть что перенести. Pure.
import type { BuffHarnessImport } from "@opencode/schema/buff-harness-import"
import { leaves, selectable, shown, type Scanned } from "./model.js"

export type Answers = {
  machine: BuffHarnessImport.Answer
  projects: Record<string, BuffHarnessImport.Answer>
}

const ANSWERS: readonly string[] = ["unanswered", "imported", "declined"]
const isAnswer = (value: unknown): value is BuffHarnessImport.Answer => ANSWERS.includes(value as string)

/** Ответы из хранилища; чужое и сломанное — как не было. */
export function answers(stored: unknown): Answers {
  const raw = stored && typeof stored === "object" ? (stored as Record<string, unknown>) : {}
  const projects = raw.projects && typeof raw.projects === "object" ? (raw.projects as Record<string, unknown>) : {}
  return {
    machine: isAnswer(raw.machine) ? raw.machine : "unanswered",
    projects: Object.fromEntries(
      Object.entries(projects).filter((entry): entry is [string, BuffHarnessImport.Answer] => isAnswer(entry[1])),
    ),
  }
}

export function answered(
  before: Answers,
  scope: BuffHarnessImport.Scope,
  projectID: string | undefined,
  value: BuffHarnessImport.Answer,
): Answers {
  if (scope === "machine") return { ...before, machine: value }
  return projectID ? { ...before, projects: { ...before.projects, [projectID]: value } } : before
}

export function offerOf(scanned: Scanned, answer: BuffHarnessImport.Answer): BuffHarnessImport.Offer {
  const importable = scanned.groups.some((group) => group.kind !== "works" && leaves(group.entries).some(selectable))
  return {
    scope: scanned.scope,
    ...(scanned.project ? { project: scanned.project.name, projectID: scanned.project.id } : {}),
    groups: scanned.groups.map((group) => ({ kind: group.kind, items: group.entries.map(shown) })),
    answer,
    importable,
    offer: answer === "unanswered" && importable,
  }
}
