// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React from 'react';
import { render, act } from '@testing-library/react';

const matchMock = vi.fn();
let apps = ['customers-repurchase'];
vi.mock('../services/customersRepurchaseService.js', () => ({ matchAnonymousBuyer: (...a) => matchMock(...a) }));
vi.mock('../core/shared.jsx', () => ({ useActiveMicroApps: () => apps }));

import { AnonymousBuyerAlert } from '../components/pos/AnonymousBuyerAlert.jsx';

const cart = (n) => Array.from({ length: n }, (_, i) => ({ id: i + 1, name: `P${i + 1}`, qty: 1 }));

describe('AnonymousBuyerAlert', () => {
  beforeEach(() => { vi.useFakeTimers(); matchMock.mockReset(); matchMock.mockResolvedValue({ matched: false }); apps = ['customers-repurchase']; });
  afterEach(() => { vi.useRealTimers(); });

  it('no consulta si la app no está instalada', async () => {
    apps = [];
    render(<AnonymousBuyerAlert cart={cart(2)} total={10} />);
    await act(async () => { vi.advanceTimersByTime(3000); });
    expect(matchMock).not.toHaveBeenCalled();
  });

  it('una ráfaga de cambios produce una sola consulta, tras la espera', async () => {
    const { rerender } = render(<AnonymousBuyerAlert cart={cart(1)} total={5} />);
    for (let i = 2; i <= 6; i++) {
      await act(async () => { vi.advanceTimersByTime(400); });
      rerender(<AnonymousBuyerAlert cart={cart(i)} total={5 * i} />);
    }
    await act(async () => { vi.advanceTimersByTime(1000); });
    expect(matchMock).not.toHaveBeenCalled();
    await act(async () => { vi.advanceTimersByTime(600); });
    expect(matchMock).toHaveBeenCalledTimes(1);
  });

  it('cancela la consulta en vuelo cuando la canasta cambia', async () => {
    let señal;
    matchMock.mockImplementation((_i, _t, _m, signal) => { señal = signal; return new Promise(() => {}); });
    const { rerender } = render(<AnonymousBuyerAlert cart={cart(1)} total={5} />);
    await act(async () => { vi.advanceTimersByTime(1600); });
    expect(señal && señal.aborted).toBe(false);
    rerender(<AnonymousBuyerAlert cart={cart(2)} total={10} />);
    expect(señal.aborted).toBe(true);
  });
});
