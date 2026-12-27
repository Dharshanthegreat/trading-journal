function escapeMqlString(val) {
  return String(val || '')
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\r/g, '')
    .replace(/\n/g, '');
}

export function generateMt5EaScript({
  webhookUrl = 'http://localhost:3001/api/mt5/webhook',
  heartbeatUrl = 'http://localhost:3001/api/mt5/heartbeat',
  apiToken = 'PASTE_YOUR_MT5_BRIDGE_TOKEN_HERE',
} = {}) {
  const safeWebhook = escapeMqlString(webhookUrl);
  const safeHeartbeat = escapeMqlString(heartbeatUrl);
  const safeToken = escapeMqlString(apiToken);

  return `//+------------------------------------------------------------------+
//|                                   TradingJournal_MT5_Bridge.mq5 |
//|                                  Copyright 2026, Trading Journal |
//|                                                                  |
//|  Setup:                                                          |
//|  1. Copy this file to MQL5\\Experts\\ in your MT5 Data Folder.   |
//|  2. Open in MetaEditor and press F7 (Compile).                   |
//|  3. In MT5 go to Tools -> Options -> Expert Advisors:            |
//|     Enable "Allow WebRequest for listed URL" and add your        |
//|     server origin (e.g. http://localhost:3001 or https://...).   |
//|  4. Attach EA to any chart and enable "Algo Trading".            |
//+------------------------------------------------------------------+
#property copyright "Trading Journal"
#property version   "3.00"
#property description "MetaTrader 5 Expert Advisor Bridge for Trading Journal."
#property description "Sends live account heartbeats and closed deals via HTTP WebRequest."

//--- Input parameters
input string   InpWebhookUrl      = "${safeWebhook}";   // Closed Deals Webhook URL
input string   InpHeartbeatUrl    = "${safeHeartbeat}"; // Heartbeat Status URL
input string   InpApiToken        = "${safeToken}";     // Personal MT5 Bridge API Token
input int      InpSyncInterval    = 30;                 // Sync Interval (Seconds)
input int      InpHistoryDays     = 30;                 // Initial History Lookback (Days)
input bool     InpSyncHistory     = true;               // Sync Historical Deals on Startup
input bool     InpSendHeartbeat   = true;               // Send Live Heartbeat Status
input bool     InpIncludeSwap     = true;               // Include Swap in Deal Profit
input long     InpMagicFilter     = 0;                  // Magic Number Filter (0 = All)
input int      InpRequestTimeout  = 8000;               // WebRequest Timeout (ms)

//--- Internal struct to store closing deals before position lookup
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
datetime lastSyncTime = 0;

//+------------------------------------------------------------------+
//| Helper: Escape a string for safe JSON output                     |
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
//| Helper: Format datetime as ISO-8601 UTC string                   |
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
//| Helper: Send JSON POST request via MT5 WebRequest                |
//+------------------------------------------------------------------+
bool SendJsonPost(string url, string jsonPayload, string &responseText, int &httpStatus)
  {
   char postData[];
   char result[];
   string resultHeaders = "";

   int byteLen = StringToCharArray(jsonPayload, postData, 0, WHOLE_ARRAY, CP_UTF8);
   if(byteLen > 0)
      ArrayResize(postData, byteLen - 1); // Remove trailing null byte

   string headers = "Content-Type: application/json\\r\\nX-MT5-Token: " + InpApiToken + "\\r\\n";

   ResetLastError();
   httpStatus = WebRequest("POST", url, headers, InpRequestTimeout, postData, result, resultHeaders);

   if(httpStatus == -1)
     {
      int err = GetLastError();
      if(err == 4014)
         Print("[MT5 Bridge] ERROR 4014: URL not allowed. Add this server origin under Tools -> Options -> Expert Advisors -> Allow WebRequest for listed URL: ", url);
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
   int    build         = TerminalInfoInteger(TERMINAL_BUILD);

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
//| Collect & send closed deals to Trading Journal webhook           |
//+------------------------------------------------------------------+
void SyncDealsHistory()
  {
   datetime toDate = TimeCurrent();
   // Rewind slightly (60s) to avoid missing deals written at the exact same second; server deduplicates by ticket
   datetime fromDate = (lastSyncTime > 0) ? (lastSyncTime - 60) : (toDate - (86400 * MathMax(InpHistoryDays, 1)));

   if(!HistorySelect(fromDate, toDate))
     {
      Print("[MT5 Bridge] Failed to select deal history range.");
      return;
     }

   int totalDeals = HistoryDealsTotal();
   ClosedDealInfo deals[];
   int dealCount = 0;

   // Pass 1: gather closing deals before querying HistorySelectByPosition
   for(int i = 0; i < totalDeals; i++)
     {
      ulong dealTicket = HistoryDealGetTicket(i);
      if(dealTicket == 0) continue;

      long dealEntry = HistoryDealGetInteger(dealTicket, DEAL_ENTRY);
      if(dealEntry != DEAL_ENTRY_OUT && dealEntry != DEAL_ENTRY_INOUT) continue;

      long dealType = HistoryDealGetInteger(dealTicket, DEAL_TYPE);
      if(dealType != DEAL_TYPE_BUY && dealType != DEAL_TYPE_SELL) continue;

      long magic = HistoryDealGetInteger(dealTicket, DEAL_MAGIC);
      if(InpMagicFilter != 0 && magic != InpMagicFilter) continue;

      string symbol = HistoryDealGetString(dealTicket, DEAL_SYMBOL);
      if(StringLen(symbol) == 0) continue;

      ArrayResize(deals, dealCount + 1);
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
      lastSyncTime = toDate;
      return;
     }

   // Pass 2: enrich entry price/time & commission from opening deal, then POST each deal
   bool allSucceeded = true;
   int sentCount = 0;
   long login = AccountInfoInteger(ACCOUNT_LOGIN);
   string server = AccountInfoString(ACCOUNT_SERVER);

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

      // Closing a Long position is recorded as a DEAL_TYPE_SELL exit deal
      string side = (deals[j].dealType == DEAL_TYPE_SELL) ? "Long" : "Short";
      double reportedProfit = InpIncludeSwap ? (deals[j].profit + deals[j].swap) : deals[j].profit;

      string payload = StringFormat(
         "{\\"token\\":\\"%s\\",\\"ticket\\":\\"%llu\\",\\"account\\":\\"%lld\\",\\"server\\":\\"%s\\",\\"symbol\\":\\"%s\\",\\"type\\":\\"%s\\",\\"volume\\":%.2f,\\"entryPrice\\":%.5f,\\"exitPrice\\":%.5f,\\"stopLoss\\":%.5f,\\"takeProfit\\":%.5f,\\"profit\\":%.2f,\\"swap\\":%.2f,\\"commission\\":%.2f,\\"entryTime\\":\\"%s\\",\\"exitTime\\":\\"%s\\",\\"comment\\":\\"%s\\"}",
         JsonEscape(InpApiToken),
         deals[j].ticket,
         login,
         JsonEscape(server),
         JsonEscape(deals[j].symbol),
         side,
         deals[j].volume,
         deals[j].entryPrice,
         deals[j].exitPrice,
         deals[j].stopLoss,
         deals[j].takeProfit,
         reportedProfit,
         deals[j].swap,
         deals[j].commission,
         FormatIsoTime(deals[j].entryTime),
         FormatIsoTime(deals[j].exitTime),
         JsonEscape(deals[j].comment)
      );

      string resp = "";
      int status = 0;
      if(SendJsonPost(InpWebhookUrl, payload, resp, status))
        {
         sentCount++;
        }
      else
        {
         allSucceeded = false;
        }
     }

   Print("[MT5 Bridge] Sync pass complete. Sent ", sentCount, "/", dealCount, " closed deal(s).");

   if(allSucceeded)
      lastSyncTime = toDate;
  }

//+------------------------------------------------------------------+
//| Expert initialization function                                   |
//+------------------------------------------------------------------+
int OnInit()
  {
   if(StringLen(InpApiToken) == 0 || StringFind(InpApiToken, "PASTE_YOUR_") == 0)
     {
      Print("[MT5 Bridge] WARNING: Set InpApiToken to your personal token from the Trading Journal MT5 Bridge page.");
     }

   Print("--------------------------------------------------");
   Print("Trading Journal MT5 Bridge v3.0 Initializing...");
   Print("Account: ", AccountInfoInteger(ACCOUNT_LOGIN), " | Server: ", AccountInfoString(ACCOUNT_SERVER));
   Print("Webhook URL: ", InpWebhookUrl);
   Print("--------------------------------------------------");

   EventSetTimer(MathMax(InpSyncInterval, 5));

   if(InpSendHeartbeat)
      SendHeartbeat();

   if(InpSyncHistory)
      SyncDealsHistory();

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
   if(InpSendHeartbeat)
      SendHeartbeat();
   SyncDealsHistory();
  }
//+------------------------------------------------------------------+
`;
}
