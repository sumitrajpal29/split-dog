// The database issues a short-lived, single-use ticket. Callers cannot
// supply object paths. The service credential never leaves the worker.
import { createClient } from 'npm:@supabase/supabase-js@2.120.0';

Deno.serve(async (request) => {
  const ticket = request.headers.get('x-receipt-ticket');
  if (request.method !== 'POST' || !ticket || !/^[a-f0-9-]{36}$/.test(ticket)) {
    return new Response(null, { status: 403 });
  }
  const client = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data, error } = await client.rpc('receipt_cleanup_batch', { p_ticket: ticket });
  if (error || !Array.isArray(data)) return new Response(null, { status: 403 });
  if (data.length) {
    const paths = data.flatMap(key => [key + '/full.jpg', key + '/thumb.jpg']);
    const removed = await client.storage.from('expense-photos').remove(paths);
    if (removed.error) return new Response(null, { status: 502 });
    const ack = await client.rpc('receipt_cleanup_ack', { p_keys: data });
    if (ack.error) return new Response(null, { status: 502 });
  }
  return Response.json({ processed: data.length });
});
