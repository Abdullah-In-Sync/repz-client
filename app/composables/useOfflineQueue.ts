import type { DraftSet } from '~/types/api'

const KEY = 'repz-offline-sets'
const DELETE_KEY = 'repz-offline-set-deletes'

export interface QueuedSet {
  workoutId: string
  localId?: string
  payload: Omit<
    DraftSet,
    | 'localId'
    | 'serverId'
    | 'exercise_name'
    | 'is_time_based'
    | 'is_distance_based'
    | 'is_load_based'
    | 'is_reps_based'
  >
}

export interface QueuedSetDelete {
  workoutId: string
  serverId: string
}

export const useOfflineQueue = () => {
  function read(): QueuedSet[] {
    if (!import.meta.client) return []
    try {
      return JSON.parse(localStorage.getItem(KEY) || '[]') as QueuedSet[]
    } catch {
      return []
    }
  }

  function write(items: QueuedSet[]) {
    localStorage.setItem(KEY, JSON.stringify(items))
  }

  function readDeletes(): QueuedSetDelete[] {
    if (!import.meta.client) return []
    try {
      return JSON.parse(localStorage.getItem(DELETE_KEY) || '[]') as QueuedSetDelete[]
    } catch {
      return []
    }
  }

  function writeDeletes(items: QueuedSetDelete[]) {
    localStorage.setItem(DELETE_KEY, JSON.stringify(items))
  }

  function enqueue(item: QueuedSet) {
    write([...read(), item])
  }

  function enqueueDelete(item: QueuedSetDelete) {
    writeDeletes([...readDeletes(), item])
  }

  /** Drop a not-yet-synced set so it is never posted. */
  function removeQueuedSet(localId: string) {
    write(read().filter((item) => item.localId !== localId))
  }

  /** Keep a not-yet-synced set's set_number in step with the local list. */
  function updateQueuedSetNumber(localId: string, setNumber: number) {
    write(
      read().map((item) =>
        item.localId === localId ? { ...item, payload: { ...item.payload, set_number: setNumber } } : item,
      ),
    )
  }

  async function flush() {
    const api = useApi()

    const deletes = readDeletes()
    const deleteLeftover: QueuedSetDelete[] = []
    for (const item of deletes) {
      try {
        await api.del(`/workouts/${item.workoutId}/sets/${item.serverId}`)
      } catch {
        deleteLeftover.push(item)
      }
    }
    writeDeletes(deleteLeftover)

    const items = read()
    const leftover: QueuedSet[] = []
    for (const item of items) {
      try {
        await api.post(`/workouts/${item.workoutId}/sets`, item.payload)
      } catch {
        leftover.push(item)
      }
    }
    write(leftover)
  }

  return {
    read,
    enqueue,
    enqueueDelete,
    removeQueuedSet,
    updateQueuedSetNumber,
    flush,
  }
}
