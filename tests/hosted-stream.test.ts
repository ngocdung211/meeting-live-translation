import {afterEach, expect, it, vi} from 'vitest';
import {translatePageTextViaHostedAi} from '../src/background/hosted-ai';
import {handleWorkerRequest} from '../src/worker/index';

afterEach(() => {vi.useRealTimers();vi.unstubAllGlobals()});
const translate = (onStream = vi.fn()) => translatePageTextViaHostedAi('加油', {
  hostedAiBaseUrl:'https://worker.example.test',uiLocale:'vi'
}, {requestId:'stream',sourceLanguage:'zh-TW',targetLanguage:'vi',includeStudy:true,onStream});

it('streams translation before vocabulary and nuance, including split UTF-8', async () => {
  let source!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({start(c){source=c}});
  const send = (text:string) => {
    const bytes = new TextEncoder().encode('data: '+JSON.stringify({candidates:[{content:{parts:[{text}]}}]})+'\n\n');
    for (const b of bytes) source.enqueue(Uint8Array.of(b));
  };
  vi.stubGlobal('fetch',(url:string,init:RequestInit) => handleWorkerRequest(new Request(url,init),
    {GEMINI_API_KEYS:'fake'}, {fetchImpl:async()=>new Response(body,{headers:{'Content-Type':'text/event-stream'}})}));
  const update=vi.fn();
  const result=translate(update);
  send('[TRANSLATION]\nCố lên!');
  await vi.waitFor(()=>expect(update).toHaveBeenCalledWith(expect.objectContaining({translatedText:'Cố lên!'})));
  send('\n[VOCAB]\n加油 (jiā yóu): cố lên\n[NUANCE]\nĐộng viên');
  source.close();
  expect(await result).toMatchObject({ok:true,translatedText:'Cố lên!',nuance:'Động viên',vocab:[{word:'加油'}]});
});

it.each([true,false])('stops stalled stream without claiming a complete translation: %s',async(started)=>{
  vi.useFakeTimers();
  vi.stubGlobal('fetch',async()=>new Response(new ReadableStream({start(c){
    if(started)c.enqueue(new TextEncoder().encode('"Cố lên!"\n'));
  }}),{headers:{'Content-Type':'application/x-ndjson'}}));
  const result=translate();
  await vi.advanceTimersByTimeAsync(started?12000:5000);
  expect(await result).toMatchObject({ok:false,code:'TIMEOUT'});
});

it('revocation aborts a partially received stream and never yields a successful result', async () => {
  const abort = new AbortController();
  const update = vi.fn();
  let cancelled = false;
  vi.stubGlobal('fetch', async () => new Response(new ReadableStream({
    start(c) { c.enqueue(new TextEncoder().encode('"Cố lên!"\n')); },
    cancel() { cancelled = true; }
  }), {headers:{'Content-Type':'application/x-ndjson'}}));
  const work = translatePageTextViaHostedAi('加油', {
    hostedAiBaseUrl:'https://worker.example.test', uiLocale:'vi'
  }, {requestId:'revoke', sourceLanguage:'zh-TW', targetLanguage:'vi', includeStudy:true,
    onStream:update, signal:abort.signal});
  await vi.waitFor(() => expect(update).toHaveBeenCalled());
  abort.abort();
  expect(await work).toMatchObject({ok:false,code:'CANCELLED'});
  expect(cancelled).toBe(true);
});

it('does not silently turn malformed NDJSON into successful partial translation', async () => {
  vi.stubGlobal('fetch', async () => new Response('"Cố lên!"\n{"error":"upstream failure"}\n',
    {headers:{'Content-Type':'application/x-ndjson'}}));
  expect(await translate()).toMatchObject({ok:false,code:'REMOTE_ERROR'});
});

it('never forwards provider thought text or upstream error details', async () => {
  const chunks = [
    {candidates:[{content:{parts:[{thought:true,text:'hidden reasoning'}, {text:'Cố lên!'}]}}]},
    {error:{message:'private upstream error detail'}}
  ].map(x => 'data: '+JSON.stringify(x)+'\n\n').join('');
  vi.stubGlobal('fetch', (url:string,init:RequestInit) => handleWorkerRequest(new Request(url,init),
    {GEMINI_API_KEYS:'fake'}, {fetchImpl:async()=>new Response(chunks,{headers:{'Content-Type':'text/event-stream'}})}));
  const update = vi.fn();
  expect(await translate(update)).toMatchObject({ok:false,code:'REMOTE_ERROR'});
  expect(JSON.stringify(update.mock.calls)).not.toMatch(/hidden reasoning|private upstream error detail/);
});

it('only uses Lite on retry, including when the stream endpoint fails', async () => {
  const used: string[] = [];
  const request = new Request('https://worker.example.test/v1/ai/translate', {
    method:'POST', body:JSON.stringify({operation:'page_translate',model:'gemini-3.1-flash-lite',
      text:'加油',sourceLanguage:'zh-TW',targetLanguage:'vi',stream:true})
  });
  const response = await handleWorkerRequest(request, {GEMINI_API_KEYS:'one,two'}, {
    randomFn:()=>0, fetchImpl:async (url) => {
      used.push(String(url)); return new Response('',{status:503});
    }
  });
  expect(response.status).toBe(502);
  expect(used).toHaveLength(2);
  expect(used.every(x=>x.includes('gemini-3.1-flash-lite:streamGenerateContent'))).toBe(true);
});
