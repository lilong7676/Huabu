// Copyright (c) Microsoft Corporation.
// Licensed under the MIT license.

import { describe, expect, it } from 'vitest';

import { mentionsToNames, namesToMentions } from './model';

const names = { U1: '简桂萍 Jane Jian (PMO)', U2: 'Jane' };

describe('draft mentions', () => {
  it('shows mentions as names and sends them back as mentions', () => {
    const raw = '<@U1> 已经发到 staging，<@U2> 你看下，<@U3> 也是';
    const shown = mentionsToNames(raw, names);
    expect(shown).toBe(
      '@简桂萍 Jane Jian (PMO) 已经发到 staging，@Jane 你看下，<@U3> 也是',
    );
    expect(namesToMentions(shown, names)).toBe(raw);
  });

  it('keeps a mention the user edited into plain text', () => {
    expect(namesToMentions('@Jane Jia 你好', { U1: 'Jane Jian' })).toBe(
      '@Jane Jia 你好',
    );
  });
});
