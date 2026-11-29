// Ponte tipada para a lib pura (lib/*.mjs, JavaScript com JSDoc, sem .d.ts).
// O validador do Claude Code não lê o JSDoc dos .mjs; os tipos ficam aqui, num
// lugar só, e o resto do mod importa daqui.

// @ts-expect-error lib/*.mjs não tem .d.ts; tipos declarados abaixo
import * as storageMod from '../lib/storage.mjs'
// @ts-expect-error idem
import * as statesMod from '../lib/states.mjs'
// @ts-expect-error idem
import * as demandMod from '../lib/demand.mjs'
// @ts-expect-error idem
import * as lockMod from '../lib/lock.mjs'
// @ts-expect-error idem
import * as sensitiveMod from '../lib/sensitive.mjs'

export type State = 'created' | 'planned' | 'todo' | 'doing' | 'done'
export type Identity = { who: string, machine: string, folder: string }
export type HistoryEvent = {
  at: string, from: State | null, to: State, by: string, machine: string,
  approved: true | false | null | 'auto', note?: string
}
export type Demand = {
  version: 1, id: string, title: string, state: State, planning: boolean,
  awaiting: string | null, doing_by: Identity | null, approved_prompt: string | null,
  branch: string | null, pr: string | null, history: HistoryEvent[],
  sections: Record<string, string>
}
export type Plan = {
  overview: string, requirements: string, acceptanceCriteria: string,
  architectureChanges: string, steps: string, testingStrategy: string,
  risks: string, executionPrompt: string
}
export type FsPort = {
  read(path: string): Promise<string>
  write(path: string, text: string): Promise<void>
  list(dir: string): Promise<string[]>
  exists(path: string): Promise<boolean>
}
export type Config = { version: number, autoApprove: boolean, dashboard: { port: number } } & Record<string, unknown>
export type Storage = {
  isEnabled(): Promise<boolean>
  readConfig(): Promise<Config>
  init(): Promise<boolean>
  list(): Promise<{ demands: Demand[], errors: { file: string, error: string }[] }>
  read(id: string): Promise<Demand>
  write(d: Demand): Promise<void>
  create(input: { title: string, idea: string, by: string, machine: string, now: string }): Promise<Demand>
}
export type Finding = { type: 'secret' | 'term', rule: string, excerpt: string }
export type LockInput = {
  isEnabled: boolean, tool: string, path?: string, command?: string,
  root: string, cwd?: string, home?: string, demands: Demand[], identity: Identity,
  pluginDir: string, settings: string, readOnly?: boolean, workAreas?: string[],
  protectedRoots?: string[], hasActive?: boolean
}

export const createStorage: (options: { root: string, fs: FsPort }) => Storage = storageMod.createStorage

export const PLAN_SECTIONS: Readonly<Record<keyof Plan, string>> = demandMod.PLAN_SECTIONS
export const readPlan: (d: Demand) => Plan | null = demandMod.readPlan
export const withPlan: (d: Demand, plan: Plan) => Demand = demandMod.withPlan

export const validatePlan: (plan: Plan | null) => string[] = statesMod.validatePlan
export const activeDemand: (demands: Demand[], identity: Identity) => Demand | null = statesMod.activeDemand
export const checkTransition: (d: Demand, to: State, ctx: { identity: Identity, demands?: Demand[], reason?: string, pr?: string }) => string | null = statesMod.checkTransition
export const transition: (d: Demand, to: State, meta: { identity: Identity, now: string, approved: HistoryEvent['approved'], note?: string, pr?: string }) => Demand = statesMod.transition

export const MESSAGES: Readonly<Record<'noDemand' | 'demandsViaPluginOnly' | 'configUserOnly' | 'plugin' | 'commitWithoutDemand' | 'outsideProject' | 'opaque' | 'gitHistory', string>> = lockMod.MESSAGES
export const isInsideWorkArea: (path: string, e: { root: string, workAreas?: string[] }) => boolean = lockMod.isInsideWorkArea
export const resolvePath: (base: string, path: string) => string = lockMod.resolvePath
export const expandHome: (path: string, home: string | null | undefined) => string = lockMod.expandHome
export const decideLock: (e: LockInput) => { allow: true } | { deny: string } = lockMod.decideLock
export const commandPaths: (e: LockInput) => string[] = lockMod.commandPaths
export const pathVerdict: (path: string, e: LockInput) => string | null = lockMod.pathVerdict
export const commandGlobs: (e: LockInput) => { dir: string, rest: string }[] = lockMod.commandGlobs
export const globVerdict: (dir: string, rest: string, e: LockInput) => string | null = lockMod.globVerdict

export const detectSensitive: (text: string, terms?: string[]) => Finding[] = sensitiveMod.detectSensitive
export const parseTerms: (text: string) => string[] = sensitiveMod.parseTerms
