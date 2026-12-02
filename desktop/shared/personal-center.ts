/** Only the trusted settings shell uses these Home resources. */
export interface PersonalAppTarget { kitId: string; installationId: string; connectionId: string; session: number }

export function personalResourceMethods(path: string): readonly string[] | undefined {
  switch (path) {
    case '/api/v1/me':
    case '/api/v1/me/connections':
    case '/api/v1/me/usage':
      return ['GET'];
    case '/api/v1/me/bootstrap':
      return ['POST'];
    case '/api/v1/me/being':
      return ['GET', 'PATCH'];
  }
  const connection = /^\/api\/v1\/me\/connections\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\/(kit-usage|grant)$/i.exec(path);
  if (connection) return connection[1] === 'kit-usage' ? ['GET'] : ['PUT', 'DELETE'];
}
