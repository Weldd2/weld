export interface User {
  username: string
  name: string
  email: string
  admin: boolean
}

export interface PageFile {
  path: string
  /** Premier titre de la page publiée ; absent tant qu'elle n'existe qu'en brouillon. */
  title?: string
  draft?: string
}

export interface Page {
  content: string
  base: string | null
  draft: boolean
  published: boolean
}

export interface Commit {
  sha: string
  author: string
  date: string
  subject: string
}

export class ApiError extends Error {
  status: number
  data: any
  constructor(status: number, data: any) {
    super(data?.error ?? `Erreur ${status}`)
    this.status = status
    this.data = data
  }
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`/api${path}`, {
    method,
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const data = await res.json().catch(() => null)
  if (!res.ok) throw new ApiError(res.status, data)
  return data as T
}

const qs = (params: Record<string, string>) => new URLSearchParams(params).toString()

export type SearchMode = 'title' | 'content'

export interface SearchResult {
  path: string
  title: string
  snippets: string[]
}

export const api = {
  search: (q: string, mode: SearchMode) =>
    request<{ results: SearchResult[]; total: number }>('GET', `/search?${qs({ q, mode })}`),
  me: () => request<{ user: User | null; needsSetup: boolean; repo: string }>('GET', '/me'),
  setup: (form: object) => request<{ user: User }>('POST', '/setup', form),
  login: (form: object) => request<{ user: User }>('POST', '/login', form),
  logout: () => request('POST', '/logout', {}),
  tree: () => request<{ files: PageFile[] }>('GET', '/tree'),
  page: (path: string) => request<Page>('GET', `/page?${qs({ path })}`),
  revision: (path: string, rev: string) => request<{ content: string }>('GET', `/page?${qs({ path, rev })}`),
  history: (path: string) => request<{ commits: Commit[] }>('GET', `/history?${qs({ path })}`),
  saveDraft: (path: string, content: string) => request('POST', '/draft', { path, content }),
  discard: (path: string) => request('POST', '/discard', { path }),
  publish: (path: string, content: string, base: string | null) =>
    request('POST', '/publish', { path, content, base }),
  remove: (path: string) => request('POST', '/delete', { path }),
  rename: (from: string, to: string) => request('POST', '/rename', { from, to }),
  users: () => request<{ users: User[] }>('GET', '/users'),
  addUser: (form: object) => request('POST', '/users', form),
  deleteUser: (username: string) => request('POST', '/users/delete', { username }),
}
