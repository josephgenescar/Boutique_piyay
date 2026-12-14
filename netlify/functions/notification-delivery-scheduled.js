exports.handler = async () => {
  const supabaseUrl = (process.env.SUPABASE_URL || "").replace(/\/+$/, "");
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (!supabaseUrl || !serviceRoleKey) {
    throw new Error("SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required.");
  }

  const response = await fetch(`${supabaseUrl}/functions/v1/notification-delivery`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${serviceRoleKey}`,
      "Content-Type": "application/json",
    },
    body: "{}",
  });
  const responseBody = await response.text();

  if (!response.ok) {
    console.error("Notification delivery Edge Function failed:", response.status, responseBody.slice(0, 2000));
    throw new Error(`Notification delivery Edge Function returned ${response.status}.`);
  }

  console.info("Notification delivery run completed:", responseBody.slice(0, 4000));
  return {
    statusCode: 200,
    body: responseBody,
  };
};
