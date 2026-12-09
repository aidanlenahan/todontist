import { describe, expect, it } from 'vitest';
import { sharedTask } from './share.js';

const q = (o: Record<string, string>) => new URLSearchParams(o);

describe('shared to the app', () => {
  it('uses the title as the name and puts the link in the description', () => {
    expect(sharedTask(q({ title: 'Great article', url: 'https://ex.com/a#b' }))).toEqual({
      text: 'Great article',
      description: 'https://ex.com/a#b',
    });
  });
  it('pulls a link out of the text', () => {
    expect(sharedTask(q({ text: 'Read this https://ex.com/x later' }))).toEqual({
      text: 'Read this later',
      description: 'https://ex.com/x',
    });
  });
  it('uses the link itself when nothing else was shared', () => {
    expect(sharedTask(q({ url: 'https://ex.com' }))).toEqual({ text: 'https://ex.com', description: '' });
  });
  it('keeps extra lines of text in the description', () => {
    expect(sharedTask(q({ text: 'Buy milk\nand eggs' }))).toEqual({
      text: 'Buy milk',
      description: 'and eggs',
    });
  });
});
