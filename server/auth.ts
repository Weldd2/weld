// Comptes stockés dans data/users.json, sessions par cookie signé (HMAC).
import { createHmac, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { UserError } from './git.ts'

export interface User {
  username: string
  name: string
  email: string
  admin: boolean
  hash: string
}

const SESSION_DAYS = 30
let usersFile = ''
let secret = Buffer.alloc(0)
let users: User[] = []

export function initAuth(dataDir: string): void {
  usersFile = join(dataDir, 'users.json')
  const secretFile = join(dataDir, 'secret')
  if (!existsSync(secretFile)) writeFileSync(secretFile, randomBytes(32).toString('hex'), { mode: 0o600 })
  secret = Buffer.from(readFileSync(secretFile, 'utf8').trim(), 'hex')
  if (existsSync(usersFile)) users = JSON.parse(readFileSync(usersFile, 'utf8'))
}

const save = () => writeFileSync(usersFile, JSON.stringify(users, null, 2), { mode: 0o600 })

function hashPassword(password: string): string {
  const salt = randomBytes(16)
  return `${salt.toString('hex')}:${scryptSync(password, salt, 32).toString('hex')}`
}

function checkPassword(password: string, stored: string): boolean {
  const [salt, hash] = stored.split(':')
  const expected = Buffer.from(hash, 'hex')
  return timingSafeEqual(scryptSync(password, Buffer.from(salt, 'hex'), expected.length), expected)
}

export const hasUsers = () => users.length > 0
export const findUser = (username: string) => users.find((u) => u.username === username)
export const publicUser = ({ hash: _, ...u }: User) => u
export const listUsers = () => users.map(publicUser)

export function createUser(input: Record<string, unknown>, admin: boolean): User {
  const username = String(input.username ?? '').trim()
  const password = String(input.password ?? '')
  const name = String(input.name ?? '').trim() || username
  const email = String(input.email ?? '').trim() || `${username}@weld.local`
  // Le nom d'utilisateur sert de nom de branche (draft/<username>).
  if (!/^[a-z0-9][a-z0-9_-]{0,31}$/.test(username)) {
    throw new UserError("Nom d'utilisateur invalide (minuscules, chiffres, - et _)")
  }
  if (password.length < 8) throw new UserError('Mot de passe trop court (8 caractères minimum)')
  if (/[<>\n]/.test(name + email)) throw new UserError('Nom ou e-mail invalide')
  if (findUser(username)) throw new UserError('Cet utilisateur existe déjà')
  const user = { username, name, email, admin, hash: hashPassword(password) }
  users.push(user)
  save()
  return user
}

export function deleteUser(username: string): void {
  users = users.filter((u) => u.username !== username)
  save()
}

export function authenticate(username: string, password: string): User | null {
  const user = findUser(username)
  return user && checkPassword(password, user.hash) ? user : null
}

const sign = (payload: string) => createHmac('sha256', secret).update(payload).digest('base64url')

export function sessionCookie(user: User | null, secure: boolean): string {
  const flags = `Path=/; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}`
  if (!user) return `weld=; Max-Age=0; ${flags}`
  const payload = `${user.username}.${Date.now() + SESSION_DAYS * 86400_000}`
  return `weld=${payload}.${sign(payload)}; Max-Age=${SESSION_DAYS * 86400}; ${flags}`
}

export function userFromCookie(header: string | undefined): User | null {
  const token = header?.split(/;\s*/).find((c) => c.startsWith('weld='))?.slice(5)
  if (!token) return null
  const i = token.lastIndexOf('.')
  const payload = token.slice(0, i)
  const given = Buffer.from(token.slice(i + 1))
  const expected = Buffer.from(sign(payload))
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null
  const j = payload.lastIndexOf('.')
  if (Number(payload.slice(j + 1)) < Date.now()) return null
  return findUser(payload.slice(0, j)) ?? null
}

export function userFromBasic(header: string | undefined): User | null {
  if (!header?.startsWith('Basic ')) return null
  const decoded = Buffer.from(header.slice(6), 'base64').toString('utf8')
  const i = decoded.indexOf(':')
  return i < 0 ? null : authenticate(decoded.slice(0, i), decoded.slice(i + 1))
}
