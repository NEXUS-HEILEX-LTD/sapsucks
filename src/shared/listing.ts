import { z } from 'zod';

export const MAX_PAGE_SIZE = 100;

/** Explicit record ids, used by pickers to resolve the label of an already selected value. */
export const idsSchema = z.array(z.string().min(1)).max(MAX_PAGE_SIZE).optional();

export const searchSchema = z.string().trim().max(200).optional();

/** The shared input of paginated, searchable list procedures. */
export const pagedListInput = {
  page: z.number().int().min(1).default(1),
  pageSize: z.number().int().min(1).max(MAX_PAGE_SIZE).default(20),
  search: searchSchema,
  ids: idsSchema,
};

export interface PagedListOptions {
  page: number;
  pageSize: number;
  search?: string;
  ids?: string[];
}

export function pageArgs(options: { page: number; pageSize: number }) {
  return { skip: (options.page - 1) * options.pageSize, take: options.pageSize };
}

export function pageResult<T>(data: T[], total: number, options: { page: number; pageSize: number }) {
  return {
    data,
    total,
    page: options.page,
    pageSize: options.pageSize,
    totalPages: Math.ceil(total / options.pageSize),
  };
}

/** A where-clause fragment restricting a list to explicit ids, or nothing when none are given. */
export function idsFilter(ids?: string[]): { id?: { in: string[] } } {
  return ids && ids.length > 0 ? { id: { in: ids } } : {};
}

/** The lines of a sales document in the order they were entered. */
export const LINE_ORDER = [{ lineNumber: 'asc' as const }, { id: 'asc' as const }];
