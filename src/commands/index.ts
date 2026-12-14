export {
  type AuthStatusDependencies,
  authStatusAction,
  authTokenAction,
  registerAuthStatusCommand,
} from "./auth-status.js";
export { registerCodeCommandGroup } from "./code/index.js";
export { registerDocsCommandGroup } from "./docs/index.js";
export {
  buildDoctorReport,
  type DoctorDependencies,
  type DoctorOptions,
  type DoctorReport,
  doctorAction,
  registerDoctorCommand,
} from "./doctor.js";
export {
  type ExampleDependencies,
  type ExampleOptions,
  exampleAction,
  registerExampleCommand,
  validateExampleCommandBeforeAction,
} from "./example.js";
export { grepAction, registerGrepCommand } from "./grep.js";
export {
  type InitDependencies,
  type InitOptions,
  type InitUninstallOptions,
  initAction,
  initUninstallAction,
  registerInitCommand,
} from "./init/index.js";
export { listAction, registerListCommand } from "./list.js";
export {
  type LoginDependencies,
  type LoginOptions,
  loginAction,
  registerLoginCommand,
} from "./login.js";
export {
  type LogoutDependencies,
  logoutAction,
  registerLogoutCommand,
} from "./logout.js";
export { registerMcpCommand } from "./mcp.js";
export { registerPkgCommandGroup } from "./pkg/index.js";
export { readAction, registerReadCommand } from "./read.js";
export {
  type ResearchCommandDependencies,
  type ResearchCommandOptions,
  registerResearchCommand,
  researchAction,
  validateResearchCommandBeforeAction,
} from "./research.js";
export {
  type ResolveCommandDependencies,
  type ResolveCommandOptions,
  registerResolveCommand,
  resolveAction,
} from "./resolve.js";
export {
  registerSearchCommand,
  registerUnifiedSearchCommands,
  type SearchCommandDependencies,
  type SearchCommandOptions,
  type SearchStatusCommandOptions,
  searchAction,
  searchStatusAction,
} from "./search.js";
export {
  registerSettingsCommand,
  type SettingsCommandDependencies,
  type SettingsOptions,
  type SettingsTermsAcceptOptions,
  settingsAction,
  settingsClearAction,
  settingsGetAction,
  settingsSetAction,
  settingsTermsAcceptAction,
  settingsTermsAction,
} from "./settings.js";

export { registerVulnsCommand } from "./vulns.js";
