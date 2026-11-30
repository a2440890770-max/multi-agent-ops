import { readFileSync } from 'node:fs';
import {
  GithubHotListSchema,
  ResearchAcceptedResultSchema,
  ResearchContextSchema,
} from '@multi-agent-ops/shared';
import { getResearchSkillMetadata } from '../agents/research/skills.js';

/** Transport/contract fixture only; repeated claims do not demonstrate semantic chapter coverage. */
export function loadResearchAgentFixture() {
  const fixture = JSON.parse(
    readFileSync(new URL('../../../shared/tests/fixtures/research.json', import.meta.url), 'utf8'),
  );
  const context = ResearchContextSchema.parse(fixture.context);
  const result = ResearchAcceptedResultSchema.parse(fixture.result);
  const skills = getResearchSkillMetadata();
  context.runtimeContext.skills = skills;
  result.metadata.skills = skills.map(({ name, version }) => ({ name, version }));
  return { context, result, hotList: GithubHotListSchema.parse(fixture.hotList) };
}
