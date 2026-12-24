import { resolve } from 'node:path';
import { once } from 'node:events';
import { createState, check } from './state.js';
import { planfixClient, scheduler } from './planfix.js';
import { store } from './store.js';
import { httpServer } from './http.js';
import { dispatcher } from './dispatch.js';
import { createJournals } from './journals.js';

export async function startService(env, request) {
  const origin = env.QA_ORIGIN;
  check(/^https:\/\/[a-z0-9.-]+(?::\d+)?$|^http:\/\/127\.0\.0\.1:\d+$/i.test(origin),
    'QA_ORIGIN должен быть HTTPS или локальным адресом 127.0.0.1.');
  check(/^[1-9]\d{0,15}$/.test(env.QA_OWNER_ID), 'Укажи QA_OWNER_ID.');
  const state = createState(resolve(env.QA_DATA || 'data'),String(env.QA_OWNER_ID));
  const api = request ?? (env.QA_PLANFIX_TOKEN ? planfixClient(env) : null);
  const revision = /^[a-f0-9]{40}$/.test(env.QA_REVISION ?? '') ? env.QA_REVISION : undefined;
  const journals=createJournals(state,env);
  const app = { state, origin, revision, journals, store:store(state,journals), sync:null,
    planfixOrigin:env.QA_PLANFIX_ORIGIN && new URL(env.QA_PLANFIX_ORIGIN).origin };
  if(api) {
    app.dispatch=dispatcher(app);
    app.sync=scheduler(state,api,Date.now,()=>{
      app.store.index.rebuild();
      app.dispatch.scan();
    });
  }
  const server = httpServer(app);
  const port = Number(env.QA_PORT || new URL(origin).port || 18980);
  server.listen(port, '127.0.0.1');
  await once(server, 'listening');
  const stopCleanup=journals.startCleanup(app.store);
  app.close = () => {
    stopCleanup();
    server.close();
    server.closeAllConnections();
  };
  return app;
}
