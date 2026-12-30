import {incompleteResponse} from './incident-client.ts';
export async function readJSON(response:Response):Promise<any>{
  let text='';
  try{text=await response.text();if(!text.trim())throw new Error();return JSON.parse(text);}
  catch{incompleteResponse(response,text);throw new Error('The server returned an incomplete response. Refresh records before trying again.');}
}

const transientStatus = new Set([408, 429, 500, 502, 503, 504]);

function pause(milliseconds: number, signal?: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(resolve, milliseconds);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        reject(signal.reason || new DOMException("Aborted", "AbortError"));
      },
      { once: true },
    );
  });
}

export async function fetchJSON<T = any>(
  input: RequestInfo | URL,
  init: RequestInit = {},
  attempts = 3,
): Promise<{ response: Response; body: T }> {
  let lastError: unknown;
  const maximumAttempts =
    String(init.method || "GET").toUpperCase() === "GET" ? attempts : 1;
  for (let attempt = 0; attempt < maximumAttempts; attempt++) {
    try {
      const response = await fetch(input, { cache: "no-store", ...init });
      try {
        const body = (await readJSON(response)) as T;
        if (
          !transientStatus.has(response.status) ||
          attempt === maximumAttempts - 1
        )
          return { response, body };
        lastError = new Error(`Temporary server error (${response.status}).`);
      } catch (error) {
        lastError = error;
        if (attempt === maximumAttempts - 1) throw error;
      }
    } catch (error) {
      if (init.signal?.aborted) throw error;
      lastError = error;
      if (attempt === maximumAttempts - 1) throw error;
    }
    await pause(200 * 2 ** attempt, init.signal || undefined);
  }
  throw lastError;
}
