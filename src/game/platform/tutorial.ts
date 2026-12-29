interface TutorialCopy {
  readonly id: string;
  readonly title: string;
  readonly body: string;
}

export type TutorialStep<State> = TutorialCopy &
  (
    | { readonly kind: 'action'; readonly complete: (state: State) => boolean }
    | { readonly kind: 'explanation' }
  );

export interface TutorialProgress {
  readonly status: 'active' | 'skipped' | 'completed';
  readonly stepId: string | null;
  readonly completedIds: readonly string[];
}

export function validateTutorialSteps<State>(
  steps: readonly TutorialStep<State>[],
): void {
  if (
    steps.length === 0 ||
    steps.length > 1_000 ||
    new Set(steps.map((step) => step.id)).size !== steps.length ||
    steps.some((step) => step.id.length === 0)
  )
    throw new Error(
      'Tutorial needs 1–1000 steps with nonempty unique stable IDs.',
    );
}

export function startTutorial<State>(
  steps: readonly TutorialStep<State>[],
): TutorialProgress {
  validateTutorialSteps(steps);
  return { status: 'active', stepId: steps[0]?.id ?? null, completedIds: [] };
}

function position<State>(
  steps: readonly TutorialStep<State>[],
  progress: TutorialProgress,
): number {
  validateTutorialSteps(steps);
  if (new Set(progress.completedIds).size !== progress.completedIds.length)
    throw new Error('Duplicate completed tutorial IDs.');
  const index = steps.findIndex((step) => step.id === progress.stepId);
  if (progress.status === 'active' && index < 0)
    throw new Error(
      'Unknown saved tutorial step; provide an explicit game migration.',
    );
  return index;
}

/** Durable completed IDs do not regress if a resource is later spent. Predicates must use authoritative game evidence. */
export function advanceTutorial<State>(
  steps: readonly TutorialStep<State>[],
  progress: TutorialProgress,
  state: State,
): TutorialProgress {
  let index = position(steps, progress);
  if (progress.status !== 'active') return progress;
  const completed = new Set(progress.completedIds);
  while (index < steps.length) {
    const step = steps[index];
    if (!step) throw new Error('Missing tutorial step.');
    if (
      !completed.has(step.id) &&
      (step.kind === 'explanation' || !step.complete(state))
    )
      break;
    completed.add(step.id);
    index += 1;
  }
  const next = steps[index];
  if (
    next?.id === progress.stepId &&
    completed.size === progress.completedIds.length
  )
    return progress;
  return {
    status: next ? 'active' : 'completed',
    stepId: next?.id ?? null,
    completedIds: [...completed],
  };
}

/** An explicit control may acknowledge only the current explanation, never an action or a stale step. */
export function acknowledgeTutorial<State>(
  steps: readonly TutorialStep<State>[],
  progress: TutorialProgress,
  stepId: string,
): TutorialProgress {
  const index = position(steps, progress);
  const current = steps[index];
  if (
    progress.status !== 'active' ||
    current?.id !== stepId ||
    current.kind !== 'explanation'
  )
    return progress;
  const next = steps[index + 1];
  return {
    status: next ? 'active' : 'completed',
    stepId: next?.id ?? null,
    completedIds: [...new Set([...progress.completedIds, stepId])],
  };
}

export function skipTutorial(progress: TutorialProgress): TutorialProgress {
  return progress.status === 'active'
    ? { ...progress, status: 'skipped' }
    : progress;
}
