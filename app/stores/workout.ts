import type { DraftSet, Exercise, LastLoggedSet, RoutineExercise, Workout } from '~/types/api'
import { lastLoggedForSet, prefillSetFields } from '~/utils/workoutPrefill'

export const useWorkoutStore = defineStore('workout', {
  state: () => ({
    session: null as Workout | null,
    blocks: [] as {
      exercise_id: string
      exercise_name: string
      is_time_based: boolean
      is_distance_based: boolean
      is_load_based: boolean
      is_reps_based: boolean
      rest_seconds: number
      rest_timer_enabled: boolean
      notes: string | null
      sets: DraftSet[]
    }[],
    startedAt: 0,
  }),
  persist: {
    pick: ['session', 'blocks', 'startedAt'],
  },
  getters: {
    volumeKg: (s) =>
      s.blocks
        .flatMap((b) => b.sets)
        .filter((set) => set.is_completed && !set.is_warmup)
        .reduce((sum, set) => sum + (set.weight_kg || 0) * (set.reps || 0), 0),
  },
  actions: {
    async start(opts: {
      name?: string
      routineId?: string
      lastLogged?: LastLoggedSet[]
      exercises?: Exercise[]
      routineExercises?: RoutineExercise[]
    }) {
      const api = useApi()
      this.session = await api.post<Workout>('/workouts', {
        name: opts.name,
        routine_id: opts.routineId,
      })
      this.startedAt = Date.now()
      this.blocks = (opts.exercises || []).map((ex) => {
        const plan = opts.routineExercises?.find((r) => r.exercise_id === ex.id)
        const setCount = Math.max(1, plan?.set_targets?.length || plan?.target_sets || 1)
        const restSeconds = plan?.rest_seconds ?? 90
        const makeSet = (setNumber: number): DraftSet => {
          const setTarget = plan?.set_targets?.[setNumber - 1]
          const previous = lastLoggedForSet(opts.lastLogged, ex.id, setNumber)
          const filled = prefillSetFields({
            exerciseId: ex.id,
            setNumber,
            plan,
            setTarget,
            lastLogged: opts.lastLogged,
            isTimeBased: ex.is_time_based,
            isDistanceBased: ex.is_distance_based,
            defaultDurationSeconds: ex.is_time_based ? 1200 : null,
          })
          return {
            localId: crypto.randomUUID(),
            exercise_id: ex.id,
            exercise_name: ex.name,
            is_time_based: ex.is_time_based,
            is_distance_based: ex.is_distance_based,
            is_load_based: ex.is_load_based,
            is_reps_based: ex.is_reps_based,
            set_number: setNumber,
            weight_kg: filled.weight_kg,
            reps: filled.reps,
            rpe: filled.rpe,
            duration_seconds: filled.duration_seconds,
            distance_km: filled.distance_km,
            rest_seconds: setTarget?.rest_seconds ?? restSeconds,
            previous_weight_kg: previous?.weight_kg ?? null,
            previous_reps: previous?.reps ?? null,
            previous_rpe: previous?.rpe ?? null,
            previous_duration_seconds: previous?.duration_seconds ?? null,
            previous_distance_km: previous?.distance_km ?? null,
            is_warmup: false,
            is_completed: false,
          }
        }
        return {
          exercise_id: ex.id,
          exercise_name: ex.name,
          is_time_based: ex.is_time_based,
          is_distance_based: ex.is_distance_based,
          is_load_based: ex.is_load_based,
          is_reps_based: ex.is_reps_based,
          rest_seconds: restSeconds,
          rest_timer_enabled: false,
          notes: plan?.notes ?? null,
          sets: Array.from({ length: setCount }, (_, i) => makeSet(i + 1)),
        }
      })
    },
    addSet(exerciseId: string) {
      const block = this.blocks.find((b) => b.exercise_id === exerciseId)
      if (!block) return
      const prev = block.sets[block.sets.length - 1]
      block.sets.push({
        localId: crypto.randomUUID(),
        exercise_id: exerciseId,
        exercise_name: block.exercise_name,
        is_time_based: block.is_time_based,
        is_distance_based: block.is_distance_based,
        is_load_based: block.is_load_based,
        is_reps_based: block.is_reps_based,
        set_number: block.sets.length + 1,
        weight_kg: prev?.weight_kg ?? null,
        reps: prev?.reps ?? null,
        rpe: prev?.rpe ?? null,
        duration_seconds: prev?.duration_seconds ?? null,
        distance_km: prev?.distance_km ?? null,
        rest_seconds: prev?.rest_seconds ?? block.rest_seconds,
        is_warmup: false,
        is_completed: false,
      })
    },
    async toggleSetDone(localId: string, done: boolean) {
      if (done) await this.completeSet(localId)
      else await this.uncompleteSet(localId)
    },
    async uncompleteSet(localId: string) {
      const api = useApi()
      if (!this.session) return
      for (const block of this.blocks) {
        const set = block.sets.find((s) => s.localId === localId)
        if (!set?.is_completed) continue
        set.is_completed = false
        if (set.serverId && navigator.onLine) {
          try {
            await api.patch(`/workouts/${this.session.id}/sets/${set.serverId}`, { is_completed: false })
          } catch {
            /* keep local state */
          }
        }
      }
    },
    async completeSet(localId: string) {
      const api = useApi()
      const queue = useOfflineQueue()
      const rest = useRestTimer()
      if (!this.session) return
      for (const block of this.blocks) {
        const set = block.sets.find((s) => s.localId === localId)
        if (!set || set.is_completed) continue
        set.is_completed = true
        const payload = {
          exercise_id: set.exercise_id,
          set_number: set.set_number,
          weight_kg: set.weight_kg,
          reps: set.reps,
          rpe: set.rpe,
          duration_seconds: set.duration_seconds,
          distance_km: set.distance_km,
          is_warmup: set.is_warmup,
          is_completed: true,
        }
        if (!navigator.onLine) {
          queue.enqueue({ workoutId: this.session.id, localId: set.localId, payload })
        } else {
          try {
            const saved = await api.post<{ id: string }>(`/workouts/${this.session.id}/sets`, payload)
            set.serverId = saved.id
          } catch {
            queue.enqueue({ workoutId: this.session.id, localId: set.localId, payload })
          }
        }
        if (block.rest_timer_enabled) {
          rest.start(set.rest_seconds ?? block.rest_seconds ?? 90)
        }
      }
    },
    async deleteSet(localId: string) {
      const api = useApi()
      const queue = useOfflineQueue()
      if (!this.session) return
      const workoutId = this.session.id
      for (const block of this.blocks) {
        const idx = block.sets.findIndex((s) => s.localId === localId)
        if (idx < 0) continue
        const removed = block.sets[idx]
        block.sets.splice(idx, 1)
        if (!removed) return

        // Never post a set the user removed before it was synced.
        queue.removeQueuedSet(removed.localId)

        // Synced sets must also be removed on the server; retry later if that fails.
        if (removed.serverId) {
          let deleted = false
          if (navigator.onLine) {
            try {
              await api.del(`/workouts/${workoutId}/sets/${removed.serverId}`)
              deleted = true
            } catch {
              /* queued below */
            }
          }
          if (!deleted) queue.enqueueDelete({ workoutId, serverId: removed.serverId })
        }

        // Close the gap so set numbers stay 1..n and "+ Add Set" stays unique.
        block.sets.forEach((set, i) => {
          const setNumber = i + 1
          if (set.set_number === setNumber) return
          set.set_number = setNumber
          queue.updateQueuedSetNumber(set.localId, setNumber)
          if (set.serverId && navigator.onLine) {
            api.patch(`/workouts/${workoutId}/sets/${set.serverId}`, { set_number: setNumber }).catch(() => {
              /* local numbering is still correct */
            })
          }
        })
        return
      }
    },
    async finish() {
      const api = useApi()
      if (!this.session) return
      await useOfflineQueue().flush()
      await api.patch(`/workouts/${this.session.id}`, { finish: true })
      this.session = null
      this.blocks = []
      this.startedAt = 0
    },
    clear() {
      this.session = null
      this.blocks = []
      this.startedAt = 0
    },
  },
})
