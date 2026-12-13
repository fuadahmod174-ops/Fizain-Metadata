export const onRequestGet = async (): Promise<Response> => {
  return new Response('google-site-verification: google799de1efaa155ec4.html', {
    status: 200,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'public, max-age=300',
    },
  });
};
