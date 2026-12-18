// The inline guide and localized operation help share the same argument shapes.
export function workToolExamples(goalTitle: string, title: string, goal: string, followUp: string) {
  return {
    'goal.create': { input: { title: goalTitle, request_id: 'g1' } },
    'task.list': { input: { scope: 'scene', limit: 2 } },
    'task.get': { input: { item_id: 'work_x' } },
    'task.create': { input: { title, goal, request_id: 'c1' } },
    'task.update': { input: { item_id: 'work_x', goal } },
    'run.start': { input: { item_id: 'work_x', request_id: 'r1' } },
    'run.send': {
      input: { task_id: 'sub_x', message: followUp, request_id: 's1' },
    },
  };
}
