/**
 * Desktop-app build identity: parsing and ordering live in
 * shared/core/client-version.ts (the admin console ranks builds with the same
 * copy). The server no longer gates features on a build: apps older than the
 * minimum (MIN_APP_VERSION, routes/app-version-gate.ts) are refused at the entrance.
 */
export {
  clientBuildOf,
  compareClientVersions,
  parseClientVersion,
  type ParsedClientVersion,
} from '../../shared/core/client-version'
