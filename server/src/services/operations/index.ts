/**
 * The business operations area's entry (業務の操作の口): only the door, the one function every entrance calls
 * (door.ts). The operations themselves (one file each, registry.ts) are reached only through it.
 */
export { createOperationsDoor, type OperationsDoorDeps } from './door'
