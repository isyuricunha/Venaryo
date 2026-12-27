import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
// Use the normal core entry point to initialise the parser's dependency graph.
import '../index.js';
import { CustomStreamParser } from './custom.js';

const containerOf = (description: string, filename?: string) =>
  (
    CustomStreamParser.prototype as unknown as {
      getParsedFile: (
        this: object,
        stream: object,
        parsed: object
      ) => { container?: string } | undefined;
    }
  ).getParsedFile.call(
    new CustomStreamParser({ preset: { type: 'custom' } } as never),
    { description },
    { filename: filename ?? description.split('\n')[0] }
  )?.container;

describe('CustomStreamParser declared container', () => {
  it('reads MP4 from a spec line', () => {
    assert.equal(containerOf('Title\n🎞 720p · MP4\n💾 932 MB'), 'mp4');
  });

  it('ignores HLS streams and MP4 mentioned in a title', () => {
    assert.equal(containerOf('Title\n🎞️ 720p\nDublado'), undefined);
    assert.equal(
      containerOf('Sample (2020)\nThe MP4 Story\n720p · HLS'),
      undefined
    );
  });

  it('keeps the container named by the file', () => {
    assert.equal(containerOf('Title\n720p · MP4', 'Title.2020.mkv'), 'mkv');
  });
});
