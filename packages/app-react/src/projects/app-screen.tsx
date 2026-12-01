import { lazy } from "react"
import type { Screen } from "../router/screens"

export default {
  route: "projects",
  component: lazy(() => import("./page").then((module) => ({ default: module.ProjectsScreen }))),
} satisfies Screen
