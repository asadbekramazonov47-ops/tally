// Where the server is: the test one on this computer, or the live one.
export const API = ['localhost', '127.0.0.1'].includes(location.hostname) ? 'http://localhost:8766/tally/api' : 'https://ybafvdjmvojoftdyakue.supabase.co/functions/v1/tally/api';
