// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

interface IERC20 {
    function transfer(address to, uint256 amount) external returns (bool);
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
}

/// @title LoanBook
/// @notice Naira loans paid straight to the person the borrower owes.
///
/// A borrower asks for a loan in cNGN to pay someone, and leaves USDT as
/// security. The lending pool is the lender's own wallet: it never sends its
/// naira to this contract. When the pool's agent approves a request, this
/// contract moves the naira from the pool's wallet to the recipient, under an
/// allowance the lender set. Repayments go straight back to the pool's wallet.
///
/// Security is set per loan by the pool's agent from the borrower's record
/// (a person verified with Self who repays on time leaves less), and is never
/// asked above `securityBps`. A person's agent can borrow too: the pool opens
/// the loan for the agent with the security the agent paid over x402, and
/// x402 repayments are recorded here with their payment reference.
///
/// What protects the borrower is written here, not left to the agent:
///  - the agent can only take USDT for a loan the borrower opened, up to what
///    is owed, and never at a rate worse than the borrower's floor;
///  - security comes back in the same transaction that closes the loan;
///  - a request the agent does not act on can be cancelled after `REQUEST_TTL`.
///
/// Rates are cNGN base units per USDT base unit, scaled by 1e6 (both tokens
/// use 6 decimals), so 1,440.5 naira per dollar is 1_440_500_000.
contract LoanBook {
    enum Status {
        None,
        Requested,
        Active,
        Closed,
        Cancelled,
        Rejected,
        Settled
    }

    struct Loan {
        address borrower;
        address recipient;
        uint96 principal; // cNGN paid to the recipient
        uint96 fee; // cNGN, fixed when the loan is opened
        uint96 repaid; // cNGN value credited so far
        uint96 security; // USDT held by this contract
        uint64 floorRate; // the worst rate the borrower accepts for USDT repayments
        uint40 requestedAt;
        uint40 dueAt;
        uint32 term; // seconds from disbursal to due date
        uint16 securityBps; // security required for this loan, set when it is paid
        Status status;
    }

    uint256 public constant RATE_SCALE = 1e6;
    uint256 public constant BPS = 10_000;
    uint256 public constant REQUEST_TTL = 10 minutes;
    uint256 public constant GRACE = 3 days;

    address public immutable pool;
    IERC20 public immutable usdt;
    IERC20 public immutable cngn;
    uint256 public immutable feeBps;
    uint256 public immutable securityBps;
    uint256 public immutable settleBelowBps;

    uint96 public minLoan;
    uint96 public maxLoan;
    uint96 public dailyCap;
    uint32 public maxTerm;

    /// @notice Loan ids start after this, so they never repeat ids from the lender's earlier loan book.
    uint256 public constant FIRST_ID_AFTER = 100;
    uint256 public loanCount = FIRST_ID_AFTER;
    mapping(uint256 => Loan) private _loans;
    mapping(uint256 => uint256) public disbursedOnDay;

    event LoanRequested(
        uint256 indexed id,
        address indexed borrower,
        address indexed recipient,
        uint256 principal,
        uint256 fee,
        uint256 security,
        uint256 floorRate,
        uint256 term
    );
    event LoanPaid(uint256 indexed id, address indexed recipient, uint256 principal, uint256 rate, uint256 dueAt, uint256 securityBps);
    event OpenedFor(uint256 indexed id, address indexed borrower, bytes32 indexed person);
    event RepaymentRecorded(uint256 indexed id, bytes32 indexed ref);
    event LoanRejected(uint256 indexed id, bytes32 reason);
    event LoanCancelled(uint256 indexed id);
    event Repaid(uint256 indexed id, address indexed payer, address token, uint256 amount, uint256 credit, uint256 rate);
    event LoanClosed(uint256 indexed id, uint256 securityReturned);
    event LoanSettled(uint256 indexed id, uint256 securityTaken, uint256 credit, uint256 shortfall, uint256 rate);
    event LimitsSet(uint256 minLoan, uint256 maxLoan, uint256 dailyCap, uint256 maxTerm);

    error NotPool();
    error NotBorrower();
    error BadStatus(Status status);
    error BadAmount();
    error BadRecipient();
    error BadTerm();
    error RateBelowFloor();
    error NotEnoughSecurity();
    error RequestExpired();
    error RequestStillOpen();
    error OverDailyCap();
    error NotDue();
    error TransferFailed();
    error BadSecurityBps();

    modifier onlyPool() {
        if (msg.sender != pool) revert NotPool();
        _;
    }

    constructor(
        address pool_,
        IERC20 usdt_,
        IERC20 cngn_,
        uint256 feeBps_,
        uint256 securityBps_,
        uint256 settleBelowBps_,
        uint96 minLoan_,
        uint96 maxLoan_,
        uint96 dailyCap_,
        uint32 maxTerm_
    ) {
        require(pool_ != address(0) && address(usdt_) != address(0) && address(cngn_) != address(0), "zero address");
        require(feeBps_ <= 1_000, "fee too high");
        require(securityBps_ >= BPS && settleBelowBps_ >= BPS && settleBelowBps_ < securityBps_, "bad ratios");
        pool = pool_;
        usdt = usdt_;
        cngn = cngn_;
        feeBps = feeBps_;
        securityBps = securityBps_;
        settleBelowBps = settleBelowBps_;
        _setLimits(minLoan_, maxLoan_, dailyCap_, maxTerm_);
    }

    // ------------------------------------------------------------------ borrower

    /// @notice Ask for `principal` cNGN to be paid to `recipient`, leaving `security` USDT.
    /// The borrower must have approved this contract for `security` plus whatever
    /// they allow the agent to collect later.
    function openLoan(address recipient, uint96 principal, uint96 security, uint64 floorRate, uint32 term)
        external
        returns (uint256 id)
    {
        id = _open(msg.sender, recipient, principal, security, floorRate, term);
        if (security > 0) _pull(usdt, msg.sender, address(this), security);
    }

    function _open(address borrower, address recipient, uint96 principal, uint96 security, uint64 floorRate, uint32 term)
        private
        returns (uint256 id)
    {
        if (recipient == address(0) || recipient == borrower || recipient == pool) revert BadRecipient();
        if (principal < minLoan || principal > maxLoan) revert BadAmount();
        if (floorRate == 0) revert BadAmount();
        if (term < 1 days || term > maxTerm) revert BadTerm();

        uint96 fee = uint96((uint256(principal) * feeBps) / BPS);
        id = ++loanCount;
        _loans[id] = Loan({
            borrower: borrower,
            recipient: recipient,
            principal: principal,
            fee: fee,
            repaid: 0,
            security: security,
            floorRate: floorRate,
            requestedAt: uint40(block.timestamp),
            dueAt: 0,
            term: term,
            securityBps: 0,
            status: Status.Requested
        });
        emit LoanRequested(id, borrower, recipient, principal, fee, security, floorRate, term);
    }

    /// @notice Take back the security of a request the agent has not acted on.
    function cancel(uint256 id) external {
        Loan storage l = _loans[id];
        if (l.borrower != msg.sender) revert NotBorrower();
        if (l.status != Status.Requested) revert BadStatus(l.status);
        if (block.timestamp <= l.requestedAt + REQUEST_TTL) revert RequestStillOpen();
        l.status = Status.Cancelled;
        uint96 s = l.security;
        l.security = 0;
        _send(usdt, l.borrower, s);
        emit LoanCancelled(id);
    }

    /// @notice Repay in cNGN. Anyone may repay any active loan; the money goes to the pool.
    function repay(uint256 id, uint96 amount) external {
        Loan storage l = _loans[id];
        if (l.status != Status.Active) revert BadStatus(l.status);
        uint96 owed = _outstanding(l);
        if (amount == 0) revert BadAmount();
        if (amount > owed) amount = owed;
        l.repaid += amount;
        _pull(cngn, msg.sender, pool, amount);
        emit Repaid(id, msg.sender, address(cngn), amount, amount, RATE_SCALE);
        if (l.repaid >= l.principal + l.fee) _close(id, l);
    }

    // ---------------------------------------------------------------- the agent

    /// @notice Open a loan for a person's agent that paid its security to the pool over x402.
    /// The security moves from the pool's wallet into this contract and goes back to
    /// `borrower` when the loan closes. `person` is a one-way reference to the Self-verified
    /// person behind the agent, so all of one person's agents share one record.
    function openLoanFor(
        address borrower,
        address recipient,
        uint96 principal,
        uint96 security,
        uint64 floorRate,
        uint32 term,
        bytes32 person
    ) external onlyPool returns (uint256 id) {
        if (borrower == address(0)) revert NotBorrower();
        id = _open(borrower, recipient, principal, security, floorRate, term);
        if (security > 0) _pull(usdt, pool, address(this), security);
        emit OpenedFor(id, borrower, person);
    }

    /// @notice Pay the recipient from the pool's wallet. `rate` is the current market rate;
    /// `reqBps` is the security this borrower must leave, never more than `securityBps`.
    function disburse(uint256 id, uint64 rate, uint16 reqBps) external onlyPool {
        Loan storage l = _loans[id];
        if (l.status != Status.Requested) revert BadStatus(l.status);
        if (block.timestamp > l.requestedAt + REQUEST_TTL) revert RequestExpired();
        if (rate < l.floorRate) revert RateBelowFloor();
        if (reqBps > securityBps) revert BadSecurityBps();
        uint256 debt = uint256(l.principal) + l.fee;
        // security valued at the market rate must cover the debt times reqBps
        if (uint256(l.security) * rate * BPS < debt * RATE_SCALE * reqBps) revert NotEnoughSecurity();
        l.securityBps = reqBps;

        uint256 day = block.timestamp / 1 days;
        uint256 today = disbursedOnDay[day] + l.principal;
        if (today > dailyCap) revert OverDailyCap();
        disbursedOnDay[day] = today;

        l.status = Status.Active;
        l.dueAt = uint40(block.timestamp + l.term);
        _pull(cngn, pool, l.recipient, l.principal);
        emit LoanPaid(id, l.recipient, l.principal, rate, l.dueAt, reqBps);
    }

    /// @notice Turn a request down; the security goes back at once.
    function reject(uint256 id, bytes32 reason) external onlyPool {
        Loan storage l = _loans[id];
        if (l.status != Status.Requested) revert BadStatus(l.status);
        l.status = Status.Rejected;
        uint96 s = l.security;
        l.security = 0;
        _send(usdt, l.borrower, s);
        emit LoanRejected(id, reason);
    }

    /// @notice Collect a repayment in USDT from the borrower's allowance.
    /// Takes at most what is owed at `rate`, and only if `rate` is at or above the borrower's floor.
    function collect(uint256 id, uint96 usdtAmount, uint64 rate) external onlyPool {
        Loan storage l = _loans[id];
        if (l.status != Status.Active) revert BadStatus(l.status);
        if (rate < l.floorRate) revert RateBelowFloor();
        uint96 owed = _outstanding(l);
        uint256 maxUsdt = _ceilDiv(uint256(owed) * RATE_SCALE, rate);
        uint256 take = usdtAmount < maxUsdt ? usdtAmount : maxUsdt;
        if (take == 0) revert BadAmount();
        uint256 credit = (take * rate) / RATE_SCALE;
        if (credit > owed) credit = owed;
        l.repaid += uint96(credit);
        _pull(usdt, l.borrower, pool, take);
        emit Repaid(id, l.borrower, address(usdt), take, credit, rate);
        if (l.repaid >= l.principal + l.fee) _close(id, l);
    }

    /// @notice Record a USDT repayment the borrower already paid to the pool over x402.
    /// `ref` is the x402 settlement transaction. Credits at most what is owed at `rate`,
    /// never below the borrower's floor.
    function recordRepayment(uint256 id, uint96 usdtAmount, uint64 rate, bytes32 ref) external onlyPool {
        Loan storage l = _loans[id];
        if (l.status != Status.Active) revert BadStatus(l.status);
        if (rate < l.floorRate) revert RateBelowFloor();
        if (usdtAmount == 0 || ref == bytes32(0)) revert BadAmount();
        uint96 owed = _outstanding(l);
        uint256 credit = (uint256(usdtAmount) * rate) / RATE_SCALE;
        if (credit > owed) credit = owed;
        l.repaid += uint96(credit);
        emit Repaid(id, l.borrower, address(usdt), usdtAmount, credit, rate);
        emit RepaymentRecorded(id, ref);
        if (l.repaid >= l.principal + l.fee) _close(id, l);
    }

    /// @notice Close an overdue or under-secured loan from its security.
    /// Only what is owed (at `rate`, never below the floor) is taken; the rest goes back.
    function settle(uint256 id, uint64 rate) external onlyPool {
        Loan storage l = _loans[id];
        if (l.status != Status.Active) revert BadStatus(l.status);
        if (rate < l.floorRate) revert RateBelowFloor();
        uint96 owed = _outstanding(l);
        bool overdue = block.timestamp > uint256(l.dueAt) + GRACE;
        // the cushion below this loan's own security level, scaled like the default one
        uint256 belowBps = (uint256(l.securityBps) * settleBelowBps) / securityBps;
        bool thin = uint256(l.security) * rate * BPS < uint256(owed) * RATE_SCALE * belowBps;
        if (!overdue && !thin) revert NotDue();

        uint256 need = _ceilDiv(uint256(owed) * RATE_SCALE, rate);
        uint256 taken = need < l.security ? need : l.security;
        uint256 credit = (taken * rate) / RATE_SCALE;
        if (credit > owed) credit = owed;
        uint256 shortfall = owed - credit;
        uint256 back = l.security - taken;

        l.repaid += uint96(credit);
        l.security = 0;
        l.status = Status.Settled;
        if (taken > 0) _send(usdt, pool, taken);
        if (back > 0) _send(usdt, l.borrower, back);
        emit LoanSettled(id, taken, credit, shortfall, rate);
    }

    function setLimits(uint96 minLoan_, uint96 maxLoan_, uint96 dailyCap_, uint32 maxTerm_) external onlyPool {
        _setLimits(minLoan_, maxLoan_, dailyCap_, maxTerm_);
    }

    // ------------------------------------------------------------------- views

    function loan(uint256 id) external view returns (Loan memory) {
        return _loans[id];
    }

    function outstanding(uint256 id) external view returns (uint256) {
        Loan storage l = _loans[id];
        return l.status == Status.Active ? _outstanding(l) : 0;
    }

    /// @notice USDT the contract would need to collect to close `id` at `rate`.
    function usdtToClose(uint256 id, uint64 rate) external view returns (uint256) {
        Loan storage l = _loans[id];
        if (l.status != Status.Active || rate == 0) return 0;
        return _ceilDiv(uint256(_outstanding(l)) * RATE_SCALE, rate);
    }

    /// @notice Minimum USDT security for a loan of `principal` at market `rate`, at `bps`.
    function securityFor(uint96 principal, uint64 rate, uint16 bps) external view returns (uint256) {
        uint256 debt = uint256(principal) + (uint256(principal) * feeBps) / BPS;
        return _ceilDiv(debt * RATE_SCALE * bps, uint256(rate) * BPS);
    }

    // ---------------------------------------------------------------- internal

    function _close(uint256 id, Loan storage l) private {
        l.status = Status.Closed;
        uint96 s = l.security;
        l.security = 0;
        if (s > 0) _send(usdt, l.borrower, s);
        emit LoanClosed(id, s);
    }

    function _outstanding(Loan storage l) private view returns (uint96) {
        uint96 debt = l.principal + l.fee;
        return l.repaid >= debt ? 0 : debt - l.repaid;
    }

    function _setLimits(uint96 minLoan_, uint96 maxLoan_, uint96 dailyCap_, uint32 maxTerm_) private {
        require(minLoan_ > 0 && minLoan_ <= maxLoan_ && maxLoan_ <= dailyCap_, "bad limits");
        require(maxTerm_ >= 1 days && maxTerm_ <= 90 days, "bad term");
        minLoan = minLoan_;
        maxLoan = maxLoan_;
        dailyCap = dailyCap_;
        maxTerm = maxTerm_;
        emit LimitsSet(minLoan_, maxLoan_, dailyCap_, maxTerm_);
    }

    function _ceilDiv(uint256 a, uint256 b) private pure returns (uint256) {
        return a == 0 ? 0 : (a - 1) / b + 1;
    }

    function _pull(IERC20 token, address from, address to, uint256 amount) private {
        (bool ok, bytes memory data) =
            address(token).call(abi.encodeCall(IERC20.transferFrom, (from, to, amount)));
        if (!ok || (data.length != 0 && !abi.decode(data, (bool)))) revert TransferFailed();
    }

    function _send(IERC20 token, address to, uint256 amount) private {
        (bool ok, bytes memory data) = address(token).call(abi.encodeCall(IERC20.transfer, (to, amount)));
        if (!ok || (data.length != 0 && !abi.decode(data, (bool)))) revert TransferFailed();
    }
}
