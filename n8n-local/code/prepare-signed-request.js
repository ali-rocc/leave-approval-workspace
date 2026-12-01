return $input.all().map((item, index) => {
  const signatureTimestamp = new Date().toISOString();
  const body = JSON.stringify(item.json.payload);

  return {
    json: {
      ...item.json,
      body,
      signatureInput: `${signatureTimestamp}.${body}`,
      signatureTimestamp,
    },
    pairedItem: { item: index },
  };
});
