import {
  defineCollections,
  defineConfig,
  defineDocs,
} from 'fumadocs-mdx/config';
import { metaSchema, pageSchema } from 'fumadocs-core/source/schema';
import { z } from 'zod';

// You can customise Zod schemas for frontmatter and `meta.json` here
// see https://fumadocs.dev/docs/mdx/collections
export const docs = defineDocs({
  dir: 'content/docs',
  docs: {
    // Keep upstream history in Git without publishing it as Venaryo guidance.
    files: [
      'getting-started/{index,deployment}{,.pt-br}.mdx',
      'apps/{index,desktop,android,smart-tv,jellyfin,playback}{,.pt-br}.mdx',
      'configuration/{accounts,setup,announcements,environment-variables}{,.pt-br}.mdx',
      'reference/{config-expressions,custom-formatter,stream-expressions,templates,version-badges,web-app-css}{,.pt-br}.mdx',
      'reference/addon-protocol/**/*{,.pt-br}.mdx',
      'guides/{groups,addon-development}{,.pt-br}.mdx',
      'credits{,.pt-br}.mdx',
      'troubleshooting{,.pt-br}.mdx',
    ],
    schema: pageSchema.extend({
      translationIncomplete: z.boolean().optional(),
    }),
    postprocess: {
      includeProcessedMarkdown: true,
    },
  },
  meta: {
    files: [
      'meta{,.pt-br}.json',
      '{getting-started,apps,configuration,guides,reference}/meta{,.pt-br}.json',
      'reference/addon-protocol/meta{,.pt-br}.json',
    ],
    schema: metaSchema,
  },
});

export const changelog = defineCollections({
  type: 'doc',
  dir: 'content/changelog',
  files: ['venaryo-*.mdx'],
  schema: pageSchema.extend({
    date: z.iso.date().or(z.date()),
    version: z.string().optional(),
    draft: z.boolean().optional(),
  }),
});

export default defineConfig({
  mdxOptions: {
    // MDX options
  },
});
