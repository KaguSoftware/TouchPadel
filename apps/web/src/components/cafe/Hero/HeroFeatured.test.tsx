import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_CAFE_SETTINGS, type MenuItem } from '@/lib/menu';
import { FLAT_WHITE } from '@/test/fixtures';
import { HeroFeatured } from './HeroFeatured';

afterEach(cleanup);

const draw = (item: MenuItem) =>
  render(<HeroFeatured locale="en" item={item} settings={DEFAULT_CAFE_SETTINGS} onOpen={() => {}} />)
    .container;

describe('HeroFeatured badges', () => {
  it('sit in their own row above the name when there is no photo', () => {
    const el = draw({ ...FLAT_WHITE, photo_url: null, discountPct: 15 });
    const row = el.querySelector('.tp-hero__badges');
    expect(row?.querySelector('.tp-hero__badge')).not.toBeNull();
    expect(row?.querySelector('.tp-hero__discount')).not.toBeNull();
    expect(row?.nextElementSibling?.classList.contains('tp-hero__featured-body')).toBe(true);
  });

  it('stay on the photo when there is one', () => {
    const el = draw({ ...FLAT_WHITE, photo_url: '/photo.jpg', discountPct: 15 });
    expect(el.querySelector('.tp-hero__badges')).toBeNull();
    expect(el.querySelector('.tp-hero__featured-photo .tp-hero__badge')).not.toBeNull();
    expect(el.querySelector('.tp-hero__featured-photo .tp-hero__discount')).not.toBeNull();
  });
});
