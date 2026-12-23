import { existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { dropKey, drops, GRANT_RATE, shopItems, shopValue } from '../src/lib/data';

describe('Expedition T-Shirt', () => {
	const tee = drops.find((d) => d.key === 'expedition-tee');

	it('is shop merch priced at 8 hours, enough to cover the print cost', () => {
		expect(tee).toBeTruthy();
		expect(tee!.name).toBe('Expedition T-Shirt');
		expect(tee!.hours).toBe(8);
		expect(tee!.value).toBe(34.44);
		expect(tee!.hours * 4.5).toBeGreaterThanOrEqual(tee!.value);
		expect(tee!.merch).toBe(true);
		expect(tee!.shopOnly).toBe(true);
		expect(tee!.about).toContain('Callum');
		expect(dropKey(tee!)).toBe('expedition-tee');
		expect(dropKey(tee!).length).toBeLessThanOrEqual(20);
	});

	it('ships with a front and a back photo, and stays off the hours trail', () => {
		expect(tee!.image).toBe('/drop-tee-front.webp');
		expect(tee!.imageBack).toBe('/drop-tee-back.webp');
		expect(existsSync('static/drop-tee-front.webp')).toBe(true);
		expect(existsSync('static/drop-tee-back.webp')).toBe(true);
		const listed = shopItems().filter((d) => d.key === 'expedition-tee');
		expect(listed).toHaveLength(1);
		expect(listed[0].imageBack).toBe('/drop-tee-back.webp');
	});
});

describe('Domain grant', () => {
	const item = drops.find((d) => d.key === 'domain-grant');

	it('is a $5 grant for 1 approved hour, not merch to ship', () => {
		expect(item).toBeTruthy();
		expect(item!.name).toBe('Domain grant');
		expect(item!.about).toBe('$5 for a domain name. Digital, so nothing to ship.');
		expect(item!.hours).toBe(1);
		expect(item!.value).toBe(5);
		expect(item!.hours * GRANT_RATE).toBe(item!.value);
		expect(item!.merch).toBeFalsy();
		expect(item!.shopOnly).toBe(true);
		expect(dropKey(item!)).toBe('domain-grant');
		expect(dropKey(item!).length).toBeLessThanOrEqual(20);
		expect(shopValue('domain-grant', item!.hours)).toBe(5);
	});

	it('is listed once in the shop with its photo, and stays off the hours trail', () => {
		expect(item!.image).toBe('/drop-domain.webp');
		expect(existsSync('static/drop-domain.webp')).toBe(true);
		const listed = shopItems().filter((d) => d.key === 'domain-grant');
		expect(listed).toHaveLength(1);
		expect(listed[0].merch).toBe(false);
		expect(listed[0].value).toBe(5);
		const keys = shopItems().map((d) => d.key);
		expect(keys[0]).toBe('domain-grant');
		expect(keys.indexOf('domain-grant')).toBeLessThan(keys.indexOf('usb-c-kit'));
		const trail = drops.filter((d) => !d.finisher && !d.shopOnly).map((d) => dropKey(d));
		expect(trail).not.toContain('domain-grant');
	});
});

describe('Art supply grant', () => {
	const item = drops.find((d) => d.key === 'art-supplies');

	it('is a $30 grant for 7 approved hours, not merch to ship', () => {
		expect(item).toBeTruthy();
		expect(item!.name).toBe('Art supply grant');
		expect(item!.about).toBe('$30 for art supplies');
		expect(item!.hours).toBe(7);
		expect(item!.value).toBe(30);
		expect(item!.merch).toBeFalsy();
		expect(item!.shopOnly).toBe(true);
		expect(dropKey(item!)).toBe('art-supplies');
		expect(dropKey(item!).length).toBeLessThanOrEqual(20);
		expect(shopValue('art-supplies', item!.hours)).toBe(30);
	});

	it('is listed once in the shop with its photo, and stays off the hours trail', () => {
		expect(item!.image).toBe('/drop-art.webp');
		expect(existsSync('static/drop-art.webp')).toBe(true);
		const listed = shopItems().filter((d) => d.key === 'art-supplies');
		expect(listed).toHaveLength(1);
		expect(listed[0].merch).toBe(false);
		expect(listed[0].value).toBe(30);
		const keys = shopItems().map((d) => d.key);
		expect(keys.indexOf('steam-game')).toBeLessThan(keys.indexOf('art-supplies'));
		expect(keys.indexOf('art-supplies')).toBeLessThan(keys.indexOf('power-bank'));
		const trail = drops.filter((d) => !d.finisher && !d.shopOnly).map((d) => dropKey(d));
		expect(trail).not.toContain('art-supplies');
	});
});

describe('variable grant dollar value', () => {
	it('pays fractional hours at the grant rate, rounded to cents', () => {
		expect(shopValue('hardware', 4.5)).toBe(4.5 * GRANT_RATE);
		expect(shopValue('hardware', 4.5)).toBe(22.5);
		expect(shopValue('ai-credits', 4.5)).toBe(27);
		expect(shopValue('souvenir', 0.25)).toBe(1.25);
		expect(shopValue('ai-credits', 0.25)).toBe(1.5);
	});
});
