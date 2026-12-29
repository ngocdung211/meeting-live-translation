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

it.each([true,false])('stops stalled stream, retaining available text: %s',async(started)=>{
  vi.useFakeTimers();
  vi.stubGlobal('fetch',async()=>new Response(new ReadableStream({start(c){
    if(started)c.enqueue(new TextEncoder().encode('"Cố lên!"\n'));
  }}),{headers:{'Content-Type':'application/x-ndjson'}}));
  const result=translate();
  await vi.advanceTimersByTimeAsync(started?12000:5000);
  expect(await result).toMatchObject(started?{ok:true,translatedText:'Cố lên!'}:{ok:false});
});
