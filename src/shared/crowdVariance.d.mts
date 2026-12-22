import type { CrowdVarianceMap, StageActorNode } from '../types/stage';

export function hashCrowdGroupSeed(str: string): number;

export function applyCrowdVarianceToActors(
  actors: StageActorNode[],
  crowdVariance?: CrowdVarianceMap | null
): StageActorNode[];

export function advanceCarriedActorsWithVariance(
  liveActors: StageActorNode[],
  crowdVariance: CrowdVarianceMap | null | undefined,
  shotDurationSec: number
): StageActorNode[];
