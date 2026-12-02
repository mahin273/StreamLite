export interface ProblemDetailsPayload {
  type?: string | undefined;
  title?: string | undefined;
  status?: number | undefined;
  detail?: string | undefined;
  code?: string | undefined;
  requestId?: string | undefined;
}

export class ApiRequestError extends Error {
  public readonly status: number;
  public readonly code: string;
  public readonly title: string;
  public readonly detail: string;

  constructor(status: number, code: string, title: string, detail: string) {
    super(detail);
    this.name = 'ApiRequestError';
    this.status = status;
    this.code = code;
    this.title = title;
    this.detail = detail;
  }
}

export async function parseApiError(res: Response): Promise<ApiRequestError> {
  let payload: ProblemDetailsPayload | undefined;
  try {
    payload = (await res.json()) as ProblemDetailsPayload;
  } catch {
    payload = undefined;
  }

  const status = payload?.status ?? res.status;
  const code = payload?.code ?? (res.status === 429 ? 'TOO_MANY_REQUESTS' : 'HTTP_ERROR');
  const title = payload?.title ?? (res.statusText || 'Request Failed');
  const detail = payload?.detail ?? `Request failed with HTTP ${res.status}`;

  return new ApiRequestError(status, code, title, detail);
}
