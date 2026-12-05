exports.handler = async (event) => {
  if (event.httpMethod === 'OPTIONS') return { statusCode: 204 };
  return {
    statusCode: 410,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      error: 'This legacy payment endpoint is disabled. Start 4Poch HTG checkout through create-order.'
    })
  };
};
