import { existsSync, mkdirSync, realpathSync } from 'node:fs'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { SavedRoom } from './room.js'

export interface RoomStore {
  load(): SavedRoom[]
  put(room: SavedRoom): void
  forget(code: string): void
  close(): void
}

/** 独立于静态资源和发布目录的单进程存档。每个房间只保留最后一次已提交状态。 */
export function openRoomStore(directory: string, webRoot: string): RoomStore {
  function assertPrivate(dir: string, root: string) {
    const path = relative(root, dir)
    if (!isAbsolute(path) && !/^\.\.(?:[\\/]|$)/.test(path)) throw Error('牌局目录不能位于网站静态目录内')
  }
  assertPrivate(resolve(directory), resolve(webRoot))
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  if (existsSync(webRoot)) assertPrivate(realpathSync(directory), realpathSync(webRoot))
  const db = new DatabaseSync(join(directory, 'rooms.sqlite'))
  try {
    // 排他锁防止两个进程各自从旧快照继续同一局。每次变更在向客户端确认前落盘。
    db.exec(`
      PRAGMA locking_mode = EXCLUSIVE;
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = FULL;
      PRAGMA journal_size_limit = 4194304;
      PRAGMA secure_delete = ON;
      BEGIN EXCLUSIVE;
      CREATE TABLE IF NOT EXISTS rooms (code TEXT PRIMARY KEY, snapshot TEXT NOT NULL);
      COMMIT;
    `)
    const save = db.prepare('INSERT OR REPLACE INTO rooms VALUES (?, ?)')
    const remove = db.prepare('DELETE FROM rooms WHERE code = ?')
    return {
      load() {
        return db.prepare('SELECT code, snapshot FROM rooms').all().map(row => {
          const room: SavedRoom = JSON.parse(String(row.snapshot))
          if (room.code !== row.code || room.version !== 1) throw Error('无法识别的牌局存档版本')
          return room
        })
      },
      put(room) { save.run(room.code, JSON.stringify(room)) },
      forget(code) { remove.run(code) },
      close() { db.close() },
    }
  } catch (error) {
    db.close()
    throw error
  }
}
