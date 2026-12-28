function escapeMqlString(val) {
  return String(val || '')
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\r/g, '')
    .replace(/\n/g, '');
}

export function generateMt5EaScript({
  webhookUrl = 'https://trading-journal-kappa-eight.vercel.app/api/mt5/webhook',
  heartbeatUrl = 'https://trading-journal-kappa-eight.vercel.app/api/mt5/heartbeat',
  apiToken = 'PASTE_YOUR_MT5_BRIDGE_TOKEN_HERE',
} = {}) {
  const safeWebhook = escapeMqlString(webhookUrl);
  const safeHeartbeat = escapeMqlString(heartbeatUrl);
  const safeToken = escapeMqlString(apiToken);

  return `//+------------------------------------------------------------------+
//|                                   TradingJournal_MT5_Bridge.mq5 |
//|                                  Copyright 2026, Trading Journal |
//|                                                                  |
//|  3-Step Setup:                                                   |
//|  1. Copy this file to MQL5\\Experts\\ and compile in MetaEditor. |
//|  2. MT5 -> Tools -> Options -> Expert Advisors:                  |
//|     Check "Allow WebRequest for listed URL" and add your site:   |
//|     e.g. https://trading-journal-kappa-eight.vercel.app          |
//|  3. Attach to ANY chart and turn ON "Algo Trading".              |
//+------------------------------------------------------------------+
#property copyright "Trading Journal"
#property version   "3.10"
#property description "Syncs ALL historical and live closed MT5 trades to Trading Journal."
#property description "Uses batched HTTP WebRequest with server-side ticket deduplication."

//--- Input parameters
input string   InpWebhookUrl       = "${safeWebhook}";   // Closed Deals Webhook URL
input string   InpHeartbeatUrl     = "${safeHeartbeat}"; // Heartbeat Status URL
input string   InpApiToken         = "${safeToken}";     // Personal MT5 Bridge API Token
input bool     InpSyncAllHistory   = true;               // Sync ALL Account History on Startup
input int      InpHistoryDays      = 0;                  // Lookback Days (0 = ALL if SyncAllHistory)
input int      InpBatchSize        = 25;                 // Deals Per Webhook Request (1-100)
input int      InpHeartbeatSeconds = 30;                 // Live Heartbeat Interval (Seconds)
input int      InpPollSeconds      = 5;                  // Catch-Up Deal Poll Interval (Seconds)
input bool     InpSendHeartbeat    = true;               // Send Live Balance/Equity Heartbeat
input bool     InpIncludeSwap      = true;               // Include Swap in Deal Profit
input long     InpMagicFilter      = 0;                  // Magic Number Filter (0 = All Trades)
input int      InpRequestTimeout   = 15000;              // WebRequest Timeout (ms)

//--- Internal struct for closing deals collected in pass 1
struct ClosedDealInfo
  {
   ulong    ticket;
   long     positionId;
   long     magic;
   long     dealType;
   string   symbol;
   double   volume;
   double   exitPrice;
   double   entryPrice;
   double   profit;
   double   swap;
   double   commission;
   double   stopLoss;
   double   takeProfit;
   datetime entryTime;
   datetime exitTime;
   string   comment;
  };

//--- Global state
datetime g_lastSyncTime      = 0;
datetime g_lastHeartbeatTime = 0;
datetime g_lastPollTime      = 0;
bool     g_syncPending       = false;
bool     g_initialSyncDone   = false;
bool     g_syncInProgress    = false;

//+------------------------------------------------------------------+
//| Escape a string for safe JSON output                             |
//+------------------------------------------------------------------+
string JsonEscape(string s)
  {
   StringReplace(s, "\\\\", "\\\\\\\\");
   StringReplace(s, "\\"", "\\\\\\"");
   StringReplace(s, "\\r", " ");
   StringReplace(s, "\\n", " ");
   StringReplace(s, "\\t", " ");
   return s;
  }

//+------------------------------------------------------------------+
//| Format datetime as ISO-8601 UTC string                           |
//+------------------------------------------------------------------+
string FormatIsoTime(datetime dt)
  {
   if(dt <= 0)
      dt = TimeCurrent();
   MqlDateTime st;
   TimeToStruct(dt, st);
   return StringFormat("%04d-%02d-%02dT%02d:%02d:%02dZ",
                       st.year, st.mon, st.day, st.hour, st.min, st.sec);
  }

//+------------------------------------------------------------------+
//| Send JSON POST request via MT5 WebRequest                        |
//+------------------------------------------------------------------+
bool SendJsonPost(string url, string jsonPayload, string &responseText, int &httpStatus)
  {
   char postData[];
   char result[];
   string resultHeaders = "";

   int byteLen = StringToCharArray(jsonPayload, postData, 0, WHOLE_ARRAY, CP_UTF8);
   if(byteLen > 0)
      ArrayResize(postData, byteLen - 1); // Strip trailing null terminator

   string headers = "Content-Type: application/json\\r\\nX-MT5-Token: " + InpApiToken + "\\r\\n";

   ResetLastError();
   httpStatus = WebRequest("POST", url, headers, InpRequestTimeout, postData, result, resultHeaders);

   if(httpStatus == -1)
     {
      int err = GetLastError();
      if(err == 4014)
         Print("[MT5 Bridge] ERROR 4014: Add this server origin in Tools -> Options -> Expert Advisors -> Allow WebRequest for listed URL: ", url);
      else
         Print("[MT5 Bridge] WebRequest failed for ", url, " | Error code: ", err);
      responseText = "";
      return false;
     }

   responseText = CharArrayToString(result, 0, WHOLE_ARRAY, CP_UTF8);
   if(httpStatus < 200 || httpStatus >= 300)
     {
      Print("[MT5 Bridge] HTTP ", httpStatus, " from ", url, " | Response: ", responseText);
      return false;
     }

   return true;
  }

//+------------------------------------------------------------------+
//| Send live account heartbeat to Trading Journal                   |
//+------------------------------------------------------------------+
bool SendHeartbeat()
  {
   if(!InpSendHeartbeat || StringLen(InpHeartbeatUrl) == 0)
      return true;

   long   login         = AccountInfoInteger(ACCOUNT_LOGIN);
   string server        = AccountInfoString(ACCOUNT_SERVER);
   string broker        = AccountInfoString(ACCOUNT_COMPANY);
   string currency      = AccountInfoString(ACCOUNT_CURRENCY);
   double balance       = AccountInfoDouble(ACCOUNT_BALANCE);
   double equity        = AccountInfoDouble(ACCOUNT_EQUITY);
   int    openPositions = PositionsTotal();
   int    build         = (int)TerminalInfoInteger(TERMINAL_BUILD);

   string payload = StringFormat(
      "{\\"token\\":\\"%s\\",\\"account\\":\\"%lld\\",\\"server\\":\\"%s\\",\\"broker\\":\\"%s\\",\\"currency\\":\\"%s\\",\\"balance\\":%.2f,\\"equity\\":%.2f,\\"openPositions\\":%d,\\"terminalBuild\\":\\"%d\\"}",
      JsonEscape(InpApiToken),
      login,
      JsonEscape(server),
      JsonEscape(broker),
      JsonEscape(currency),
      balance,
      equity,
      openPositions,
      build
   );

   string resp = "";
   int status = 0;
   return SendJsonPost(InpHeartbeatUrl, payload, resp, status);
  }

//+------------------------------------------------------------------+
//| Collect & batch-send closed deals to Trading Journal webhook     |
//+------------------------------------------------------------------+
void SyncDealsHistory(bool fullScan)
  {
   if(g_syncInProgress)
      return;
   g_syncInProgress = true;

   datetime toDate = TimeCurrent() + 60; // Small forward buffer for broker clock skew
   datetime fromDate;

   if(fullScan)
     {
      if(InpSyncAllHistory || InpHistoryDays <= 0)
         fromDate = D'2000.01.01 00:00:00';
      else
         fromDate = TimeCurrent() - (86400 * InpHistoryDays);
     }
   else
     {
      // Overlap 2 minutes to prevent missing deals written at same second; server deduplicates by ticket
      fromDate = (g_lastSyncTime > 120) ? (g_lastSyncTime - 120) : D'2000.01.01 00:00:00';
     }

   if(!HistorySelect(fromDate, toDate))
     {
      Print("[MT5 Bridge] Failed to select deal history range.");
      g_syncInProgress = false;
      return;
     }

   int totalDeals = HistoryDealsTotal();
   ClosedDealInfo deals[];
   int dealCount = 0;

   // Pass 1: collect closing deals BEFORE calling HistorySelectByPosition
   for(int i = 0; i < totalDeals; i++)
     {
      ulong dealTicket = HistoryDealGetTicket(i);
      if(dealTicket == 0) continue;

      long dealEntry = HistoryDealGetInteger(dealTicket, DEAL_ENTRY);
      if(dealEntry != DEAL_ENTRY_OUT && dealEntry != DEAL_ENTRY_INOUT && dealEntry != DEAL_ENTRY_OUT_BY) continue;

      long dealType = HistoryDealGetInteger(dealTicket, DEAL_TYPE);
      if(dealType != DEAL_TYPE_BUY && dealType != DEAL_TYPE_SELL) continue;

      long magic = HistoryDealGetInteger(dealTicket, DEAL_MAGIC);
      if(InpMagicFilter != 0 && magic != InpMagicFilter) continue;

      string symbol = HistoryDealGetString(dealTicket, DEAL_SYMBOL);
      if(StringLen(symbol) == 0) continue;

      ArrayResize(deals, dealCount + 1, 100);
      deals[dealCount].ticket     = dealTicket;
      deals[dealCount].positionId = HistoryDealGetInteger(dealTicket, DEAL_POSITION_ID);
      deals[dealCount].magic      = magic;
      deals[dealCount].dealType   = dealType;
      deals[dealCount].symbol     = symbol;
      deals[dealCount].volume     = HistoryDealGetDouble(dealTicket, DEAL_VOLUME);
      deals[dealCount].exitPrice  = HistoryDealGetDouble(dealTicket, DEAL_PRICE);
      deals[dealCount].entryPrice = deals[dealCount].exitPrice;
      deals[dealCount].profit     = HistoryDealGetDouble(dealTicket, DEAL_PROFIT);
      deals[dealCount].swap       = HistoryDealGetDouble(dealTicket, DEAL_SWAP);
      deals[dealCount].commission = HistoryDealGetDouble(dealTicket, DEAL_COMMISSION);
      deals[dealCount].stopLoss   = HistoryDealGetDouble(dealTicket, DEAL_SL);
      deals[dealCount].takeProfit = HistoryDealGetDouble(dealTicket, DEAL_TP);
      deals[dealCount].exitTime   = (datetime)HistoryDealGetInteger(dealTicket, DEAL_TIME);
      deals[dealCount].entryTime  = deals[dealCount].exitTime;
      deals[dealCount].comment    = HistoryDealGetString(dealTicket, DEAL_COMMENT);
      dealCount++;
     }

   if(dealCount == 0)
     {
      g_lastSyncTime = TimeCurrent();
      g_initialSyncDone = true;
      g_syncPending = false;
      g_syncInProgress = false;
      if(fullScan)
         Print("[MT5 Bridge] Initial scan complete: 0 closed deals found.");
      return;
     }

   // Pass 2: enrich entry price, entry time, and opening commission from matching DEAL_ENTRY_IN
   for(int j = 0; j < dealCount; j++)
     {
      if(deals[j].positionId > 0 && HistorySelectByPosition(deals[j].positionId))
        {
         int posDeals = HistoryDealsTotal();
         for(int k = 0; k < posDeals; k++)
           {
            ulong posTicket = HistoryDealGetTicket(k);
            long entryFlag = HistoryDealGetInteger(posTicket, DEAL_ENTRY);
            if(entryFlag == DEAL_ENTRY_IN)
              {
               deals[j].entryPrice = HistoryDealGetDouble(posTicket, DEAL_PRICE);
               deals[j].entryTime  = (datetime)HistoryDealGetInteger(posTicket, DEAL_TIME);
               deals[j].commission += HistoryDealGetDouble(posTicket, DEAL_COMMISSION);
               if(deals[j].stopLoss <= 0)
                  deals[j].stopLoss = HistoryDealGetDouble(posTicket, DEAL_SL);
               if(deals[j].takeProfit <= 0)
                  deals[j].takeProfit = HistoryDealGetDouble(posTicket, DEAL_TP);
               break;
              }
           }
        }
     }

   // Pass 3: upload in clean batches
   int batchSize = MathMax(1, MathMin(InpBatchSize, 100));
   long login = AccountInfoInteger(ACCOUNT_LOGIN);
   string server = AccountInfoString(ACCOUNT_SERVER);
   bool allSucceeded = true;
   int uploadedDeals = 0;

   for(int start = 0; start < dealCount; start += batchSize)
     {
      int end = MathMin(start + batchSize, dealCount);
      string dealsJson = "[";

      for(int idx = start; idx < end; idx++)
        {
         if(idx > start)
            dealsJson += ",";

         // Closing a Buy/Long position creates a DEAL_TYPE_SELL exit deal
         string side = (deals[idx].dealType == DEAL_TYPE_SELL) ? "Long" : "Short";
         double reportedProfit = InpIncludeSwap ? (deals[idx].profit + deals[idx].swap) : deals[idx].profit;

         dealsJson += StringFormat(
            "{\\"ticket\\":\\"%llu\\",\\"account\\":\\"%lld\\",\\"server\\":\\"%s\\",\\"symbol\\":\\"%s\\",\\"type\\":\\"%s\\",\\"volume\\":%.2f,\\"entryPrice\\":%.5f,\\"exitPrice\\":%.5f,\\"stopLoss\\":%.5f,\\"takeProfit\\":%.5f,\\"profit\\":%.2f,\\"swap\\":%.2f,\\"commission\\":%.2f,\\"entryTime\\":\\"%s\\",\\"exitTime\\":\\"%s\\",\\"comment\\":\\"%s\\"}",
            deals[idx].ticket,
            login,
            JsonEscape(server),
            JsonEscape(deals[idx].symbol),
            side,
            deals[idx].volume,
            deals[idx].entryPrice,
            deals[idx].exitPrice,
            deals[idx].stopLoss,
            deals[idx].takeProfit,
            reportedProfit,
            deals[idx].swap,
            deals[idx].commission,
            FormatIsoTime(deals[idx].entryTime),
            FormatIsoTime(deals[idx].exitTime),
            JsonEscape(deals[idx].comment)
         );
        }

      dealsJson += "]";
      string payload = StringFormat("{\\"token\\":\\"%s\\",\\"deals\\":%s}", JsonEscape(InpApiToken), dealsJson);

      string resp = "";
      int status = 0;
      if(SendJsonPost(InpWebhookUrl, payload, resp, status))
        {
         uploadedDeals += (end - start);
        }
      else
        {
         allSucceeded = false;
        }
     }

   if(fullScan || uploadedDeals > 0)
      Print("[MT5 Bridge] Synced batch pass: ", uploadedDeals, "/", dealCount, " closed deal(s) delivered.");

   if(allSucceeded)
     {
      g_lastSyncTime = TimeCurrent();
      g_initialSyncDone = true;
      g_syncPending = false;
     }

   g_syncInProgress = false;
  }

//+------------------------------------------------------------------+
//| Trigger near-instant sync when a trade closes in MT5             |
//+------------------------------------------------------------------+
void OnTradeTransaction(const MqlTradeTransaction &trans,
                        const MqlTradeRequest &request,
                        const MqlTradeResult &result)
  {
   if(trans.type == TRADE_TRANSACTION_DEAL_ADD)
     {
      g_syncPending = true;
     }
  }

//+------------------------------------------------------------------+
//| Expert initialization function                                   |
//+------------------------------------------------------------------+
int OnInit()
  {
   if(StringLen(InpApiToken) == 0 || StringFind(InpApiToken, "PASTE_YOUR_") == 0)
      Print("[MT5 Bridge] WARNING: Paste your personal token from the Trading Journal MT5 Bridge page.");

   Print("--------------------------------------------------");
   Print("Trading Journal MT5 Bridge v3.1 Initializing...");
   Print("Account: ", AccountInfoInteger(ACCOUNT_LOGIN), " | Server: ", AccountInfoString(ACCOUNT_SERVER));
   Print("History Mode: ", InpSyncAllHistory ? "ALL ACCOUNT HISTORY" : ("Last " + IntegerToString(InpHistoryDays) + " days"));
   Print("Webhook URL: ", InpWebhookUrl);
   Print("--------------------------------------------------");

   EventSetTimer(1); // 1s tick allows near-instant post-close sync without blocking MT5

   if(InpSendHeartbeat)
     {
      SendHeartbeat();
      g_lastHeartbeatTime = TimeCurrent();
     }

   // Sync full history right away on startup
   SyncDealsHistory(true);
   g_lastPollTime = TimeCurrent();

   return(INIT_SUCCEEDED);
  }

//+------------------------------------------------------------------+
//| Expert deinitialization function                                 |
//+------------------------------------------------------------------+
void OnDeinit(const int reason)
  {
   EventKillTimer();
   Print("Trading Journal MT5 Bridge Deinitialized. Reason code: ", reason);
  }

//+------------------------------------------------------------------+
//| Timer event function                                             |
//+------------------------------------------------------------------+
void OnTimer()
  {
   datetime now = TimeCurrent();

   if(InpSendHeartbeat && (now - g_lastHeartbeatTime) >= MathMax(InpHeartbeatSeconds, 5))
     {
      SendHeartbeat();
      g_lastHeartbeatTime = now;
     }

   if(g_syncPending || (now - g_lastPollTime) >= MathMax(InpPollSeconds, 2))
     {
      SyncDealsHistory(!g_initialSyncDone);
      g_lastPollTime = now;
     }
  }
//+------------------------------------------------------------------+
`;
}
