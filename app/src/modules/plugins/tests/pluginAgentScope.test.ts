import { expect, test } from 'vitest';

import { isInsideProjects, normalizeProjectPath, sameProjectPath } from '@/modules/plugins/contributions/agentScope';

test('project paths compare without trailing slashes, and Windows drive paths ignore case and slash style', () => {
  expect(normalizeProjectPath('/work/app/')).toBe('/work/app');
  expect(sameProjectPath('C:\\Work\\App', 'c:/work/app/')).toBe(true);
  expect(sameProjectPath('/Work/App', '/work/app')).toBe(false);
});

test('a project-scoped plugin is in effect in a picked project and the folders inside it only', () => {
  expect(isInsideProjects('/work/app', ['/work/app'])).toBe(true);
  expect(isInsideProjects('/work/app/src', ['/work/app'])).toBe(true);
  expect(isInsideProjects('/work/app-other', ['/work/app'])).toBe(false);
  expect(isInsideProjects('/work', ['/work/app'])).toBe(false);
  expect(isInsideProjects('D:\\Code\\Site\\pages', ['d:/code/site'])).toBe(true);
  expect(isInsideProjects(null, ['/work/app'])).toBe(false);
  expect(isInsideProjects('/work/app', [])).toBe(false);
});
