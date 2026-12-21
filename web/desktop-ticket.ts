export interface DesktopTicket {
  ticket: string;
  connect_url: string;
  expires_at: string;
}

export function desktopURL(base: string, ticket: DesktopTicket) {
  const url = new URL(ticket.connect_url, base);
  if (
    url.origin + url.pathname !== new URL('desktop/connect', base).href ||
    url.hash ||
    url.username ||
    url.password ||
    !ticket.ticket ||
    url.searchParams.get('ticket') !== ticket.ticket ||
    [...url.searchParams.keys()].join() !== 'ticket' ||
    !(Date.parse(ticket.expires_at) > Date.now())
  )
    return null;
  return url.href;
}
