// Reading a filter typed into a text box: the connections page and the filter tester use it.
// The check is parseFilter from @hdl/shared, the same function the api and fan-out run.
import { parseFilter } from '@hdl/shared';
import { ApiRequestError } from './api';

/**
 * Empty text means "no filter" (null). Anything else must be JSON that parseFilter accepts.
 * Problems are thrown as an ApiRequestError with paths, shaped like the api's 400.
 */
export function readFilterText(text: string): unknown {
  if (text.trim() === '') return null;
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    throw new ApiRequestError(
      400,
      'VALIDATION_ERROR',
      `The filter is not valid JSON: ${error instanceof Error ? error.message : 'parse error'}`,
    );
  }
  const parsed = parseFilter(value);
  if (!parsed.ok) {
    throw new ApiRequestError(
      400,
      'VALIDATION_ERROR',
      'The filter is not valid.',
      parsed.issues.map((issue) => ({
        path: issue.path === '' ? 'filter' : `filter.${issue.path}`,
        message: issue.message,
      })),
    );
  }
  return value;
}

/** A stored filter as editable text. */
export const filterToText = (filter: unknown): string =>
  filter === null || filter === undefined ? '' : JSON.stringify(filter, null, 2);
