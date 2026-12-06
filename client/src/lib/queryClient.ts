import { QueryClient, QueryFunction } from "@tanstack/react-query";
import { getServerUrl, getSessionToken } from './server-url';

async function throwIfResNotOk(res: Response) {
  if (!res.ok) {
    const text = (await res.text()) || res.statusText;
    throw new Error(`${res.status}: ${text}`);
  }
}

// Server URL'yi environment variable'dan al, yoksa mevcut origin'i kullan
const SERVER_URL = getServerUrl();

function authHeaders(): Record<string, string> {
  const token = getSessionToken();
  return token ? { Authorization: `Bearer ${token}` } : {};
}

export async function apiRequest(
  method: string,
  url: string,
  data?: unknown | undefined,
): Promise<Response> {
  // URL'yi server adresi ile birleştir
  const fullUrl = url.startsWith('http') ? url : `${SERVER_URL}${url}`;

  // Dosya yüklemelerinde (FormData) içerik türünü tarayıcı kendisi koyar.
  const isForm = typeof FormData !== 'undefined' && data instanceof FormData;
  const res = await fetch(fullUrl, {
    method,
    headers: { ...authHeaders(), ...(data && !isForm ? { "Content-Type": "application/json" } : {}) },
    body: isForm ? data : data ? JSON.stringify(data) : undefined,
    credentials: "include",
  });

  await throwIfResNotOk(res);
  return res;
}

type UnauthorizedBehavior = "returnNull" | "throw";
export const getQueryFn: <T>(options: {
  on401: UnauthorizedBehavior;
}) => QueryFunction<T> =
  ({ on401: unauthorizedBehavior }) =>
  async ({ queryKey }) => {
    const fullUrl = (queryKey[0] as string).startsWith('http')
      ? queryKey[0] as string
      : `${SERVER_URL}${queryKey[0] as string}`;

    const res = await fetch(fullUrl, {
      headers: authHeaders(),
      credentials: "include",
    });

    if (unauthorizedBehavior === "returnNull" && res.status === 401) {
      return null;
    }

    await throwIfResNotOk(res);
    return await res.json();
  };

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      queryFn: getQueryFn({ on401: "throw" }),
      refetchInterval: false,
      refetchOnWindowFocus: false,
      staleTime: Infinity,
      retry: false,
    },
    mutations: {
      retry: false,
    },
  },
});
