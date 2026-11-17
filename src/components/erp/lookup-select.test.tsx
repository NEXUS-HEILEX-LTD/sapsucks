/**
 * @vitest-environment jsdom
 */
import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const useQuery = vi.hoisted(() => vi.fn());
vi.mock('@/lib/trpc/client', () => ({
  trpc: { inventory: { products: { list: { useQuery } } } },
}));

import { LookupSelect } from './lookup-select';

const firstPage = {
  data: [
    { id: 'p1', name: 'Anchor bolt', sku: 'AB-1' },
    { id: 'p2', name: 'Bracket', sku: 'BR-2' },
  ],
  total: 45,
  page: 1,
  pageSize: 20,
  totalPages: 3,
};

function queryResult(data: unknown) {
  return { data, error: null, isLoading: false, isFetching: false };
}

/** Input of the most recent list query (as opposed to the selected-id lookup). */
function lastListInput() {
  const calls = useQuery.mock.calls.filter(([input]) => !('ids' in (input as object)));
  return calls.at(-1)?.[0];
}

function renderPicker(value = '', onChange = vi.fn()) {
  return render(
    <LookupSelect
      id="product"
      procedure="inventory.products.list"
      label="Product"
      secondaryKey="sku"
      filters={{ isActive: true }}
      value={value}
      onChange={onChange}
    />
  );
}

describe('LookupSelect', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    useQuery.mockReset();
    useQuery.mockImplementation((input: { ids?: string[] }, options: { enabled?: boolean }) => {
      if (!input.ids) return queryResult(firstPage);
      return options.enabled
        ? queryResult({ data: [{ id: input.ids[0], name: 'Archived gasket', sku: 'AG-9' }], total: 1 })
        : queryResult(undefined);
    });
  });

  afterEach(() => vi.useRealTimers());

  it('asks the server for one page of active matches', () => {
    renderPicker();

    expect(useQuery).toHaveBeenCalledWith(
      { isActive: true, page: 1, pageSize: 20 },
      expect.objectContaining({ enabled: true })
    );
    expect(screen.getByRole('option', { name: 'Anchor bolt · AB-1' })).toBeTruthy();
    expect(screen.getByText('1–20 of 45')).toBeTruthy();
  });

  it('searches on the server after the user stops typing', () => {
    renderPicker();

    fireEvent.change(screen.getByLabelText('Search product'), { target: { value: ' brac ' } });
    expect(useQuery).not.toHaveBeenCalledWith(expect.objectContaining({ search: 'brac' }), expect.anything());
    act(() => {
      vi.advanceTimersByTime(300);
    });

    expect(lastListInput()).toEqual({ isActive: true, page: 1, pageSize: 20, search: 'brac' });
  });

  it('pages through results and returns to the first page for a new search', () => {
    renderPicker();

    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(lastListInput()).toEqual({ isActive: true, page: 2, pageSize: 20 });

    fireEvent.change(screen.getByLabelText('Search product'), { target: { value: 'anchor' } });
    act(() => {
      vi.advanceTimersByTime(300);
    });
    expect(lastListInput()).toEqual({ isActive: true, page: 1, pageSize: 20, search: 'anchor' });
  });

  it('shows a selected record that is not on the current page by resolving its id', () => {
    renderPicker('p99');

    expect(useQuery).toHaveBeenCalledWith(
      { ids: ['p99'], page: 1, pageSize: 1 },
      expect.objectContaining({ enabled: true })
    );
    const select = screen.getByRole('combobox') as HTMLSelectElement;
    expect(select.value).toBe('p99');
    expect(screen.getByRole('option', { name: 'Archived gasket · AG-9' })).toBeTruthy();
  });

  it('reports the chosen id and row', () => {
    const onChange = vi.fn();
    renderPicker('', onChange);

    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'p2' } });

    expect(onChange).toHaveBeenCalledWith('p2', firstPage.data[1]);
  });
});
