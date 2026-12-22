End with one decision block, which ReviewBuddy applies to the issue:

```reviewbuddy-issue-decision
{"decision": "open"}
```

`decision` is `open` when the issue still stands, `fixed`, or `notWorthFixing` when it is wrong or
falls below the bar. With `open`, add `body` or `priority` only to correct the issue.
