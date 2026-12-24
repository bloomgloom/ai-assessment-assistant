import { ACTIVITY_COLUMNS as activityColumns, type PlanSources } from '../../../server/src/services/activityRules';

export { activityColumns, type PlanSources };
export { hasMaterials, isMaterialNumber, materialEntries } from '../../../server/src/services/activityRules';
export type SourceField = keyof PlanSources;

export const emptySources = Object.fromEntries(activityColumns.map(([, key]) => [key, ''])) as PlanSources;
