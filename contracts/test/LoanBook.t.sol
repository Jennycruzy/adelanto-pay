// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {LoanBook, IERC20} from "../src/LoanBook.sol";

contract Token {
    string public symbol;
    uint8 public constant decimals = 6;
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    constructor(string memory s) {
        symbol = s;
    }

    function mint(address to, uint256 a) external {
        balanceOf[to] += a;
    }

    function approve(address s, uint256 a) external returns (bool) {
        allowance[msg.sender][s] = a;
        return true;
    }

    function transfer(address to, uint256 a) external returns (bool) {
        balanceOf[msg.sender] -= a;
        balanceOf[to] += a;
        return true;
    }

    function transferFrom(address f, address to, uint256 a) external returns (bool) {
        uint256 al = allowance[f][msg.sender];
        if (al != type(uint256).max) allowance[f][msg.sender] = al - a;
        balanceOf[f] -= a;
        balanceOf[to] += a;
        return true;
    }
}

contract LoanBookTest is Test {
    LoanBook book;
    Token usdt;
    Token cngn;

    address pool = makeAddr("pool");
    address ada = makeAddr("ada");
    address landlord = makeAddr("landlord");
    address stranger = makeAddr("stranger");

    uint64 constant RATE = 1_440_000_000; // ₦1,440 per $1
    uint64 constant FLOOR = 1_396_800_000; // 97% of RATE
    uint96 constant N = 1e6; // one naira in cNGN base units
    uint96 constant D = 1e6; // one dollar in USDT base units

    function setUp() public {
        usdt = new Token("USDT");
        cngn = new Token("cNGN");
        book = new LoanBook(
            pool, IERC20(address(usdt)), IERC20(address(cngn)), 150, 12_500, 11_000, 500 * N, 3_000 * N, 10_000 * N, 30 days
        );
        cngn.mint(pool, 50_000 * N);
        vm.prank(pool);
        cngn.approve(address(book), type(uint256).max);
        usdt.mint(ada, 20 * D);
        vm.prank(ada);
        usdt.approve(address(book), type(uint256).max);
    }

    function _open(uint96 principal) internal returns (uint256 id) {
        uint96 sec = uint96(book.securityFor(principal, RATE, 12_500));
        vm.prank(ada);
        id = book.openLoan(landlord, principal, sec, FLOOR, 14 days);
    }

    function _openAndPay(uint96 principal) internal returns (uint256 id) {
        id = _open(principal);
        vm.prank(pool);
        book.disburse(id, RATE, 12_500);
    }

    // ------------------------------------------------------------- happy path

    function test_open_pay_collect_close() public {
        uint256 id = _open(2_000 * N);
        LoanBook.Loan memory l = book.loan(id);
        assertEq(uint8(l.status), uint8(LoanBook.Status.Requested));
        assertEq(l.fee, 30 * N); // 1.5%
        assertEq(usdt.balanceOf(address(book)), l.security);

        vm.prank(pool);
        book.disburse(id, RATE, 12_500);
        assertEq(cngn.balanceOf(landlord), 2_000 * N, "recipient paid");
        assertEq(book.outstanding(id), 2_030 * N);

        uint256 need = book.usdtToClose(id, RATE);
        uint256 adaBefore = usdt.balanceOf(ada);
        vm.prank(pool);
        book.collect(id, uint96(need), RATE);

        l = book.loan(id);
        assertEq(uint8(l.status), uint8(LoanBook.Status.Closed));
        assertEq(usdt.balanceOf(pool), need, "repayment went to the pool");
        assertEq(usdt.balanceOf(ada), adaBefore - need + book.securityFor(2_000 * N, RATE, 12_500), "security back");
        assertEq(usdt.balanceOf(address(book)), 0);
    }

    function test_repay_in_cngn_by_anyone() public {
        uint256 id = _openAndPay(1_000 * N);
        cngn.mint(stranger, 2_000 * N);
        vm.startPrank(stranger);
        cngn.approve(address(book), type(uint256).max);
        book.repay(id, 600 * N);
        assertEq(book.outstanding(id), 415 * N);
        book.repay(id, 2_000 * N); // capped at what is owed
        vm.stopPrank();
        assertEq(uint8(book.loan(id).status), uint8(LoanBook.Status.Closed));
        assertEq(cngn.balanceOf(stranger), 2_000 * N - 1_015 * N);
    }

    function test_partial_collect_then_close() public {
        uint256 id = _openAndPay(3_000 * N);
        vm.startPrank(pool);
        book.collect(id, 1 * D, RATE);
        assertEq(book.outstanding(id), 3_045 * N - 1_440 * N);
        book.collect(id, 100 * D, RATE); // capped
        vm.stopPrank();
        assertEq(uint8(book.loan(id).status), uint8(LoanBook.Status.Closed));
    }

    // -------------------------------------------------------- borrower guards

    function test_collect_never_below_floor() public {
        uint256 id = _openAndPay(1_000 * N);
        vm.prank(pool);
        vm.expectRevert(LoanBook.RateBelowFloor.selector);
        book.collect(id, 1 * D, FLOOR - 1);
    }

    function test_only_pool_acts() public {
        uint256 id = _open(1_000 * N);
        vm.startPrank(stranger);
        vm.expectRevert(LoanBook.NotPool.selector);
        book.disburse(id, RATE, 12_500);
        vm.expectRevert(LoanBook.NotPool.selector);
        book.reject(id, "x");
        vm.expectRevert(LoanBook.NotPool.selector);
        book.collect(id, 1, RATE);
        vm.expectRevert(LoanBook.NotPool.selector);
        book.settle(id, RATE);
        vm.expectRevert(LoanBook.NotPool.selector);
        book.setLimits(1, 2, 3, 1 days);
        vm.stopPrank();
    }

    function test_cancel_after_ttl_returns_security() public {
        uint256 id = _open(1_000 * N);
        vm.prank(ada);
        vm.expectRevert(LoanBook.RequestStillOpen.selector);
        book.cancel(id);
        skip(10 minutes + 1);
        vm.prank(pool);
        vm.expectRevert(LoanBook.RequestExpired.selector);
        book.disburse(id, RATE, 12_500);
        vm.prank(ada);
        book.cancel(id);
        assertEq(usdt.balanceOf(ada), 20 * D);
        assertEq(uint8(book.loan(id).status), uint8(LoanBook.Status.Cancelled));
    }

    function test_only_borrower_cancels() public {
        uint256 id = _open(1_000 * N);
        skip(11 minutes);
        vm.prank(stranger);
        vm.expectRevert(LoanBook.NotBorrower.selector);
        book.cancel(id);
    }

    function test_reject_returns_security() public {
        uint256 id = _open(1_000 * N);
        vm.prank(pool);
        book.reject(id, "over_person_limit");
        assertEq(usdt.balanceOf(ada), 20 * D);
        assertEq(uint8(book.loan(id).status), uint8(LoanBook.Status.Rejected));
        vm.prank(pool);
        vm.expectRevert(abi.encodeWithSelector(LoanBook.BadStatus.selector, LoanBook.Status.Rejected));
        book.disburse(id, RATE, 12_500);
    }

    // ---------------------------------------------------------- lender guards

    function test_disburse_needs_enough_security() public {
        uint96 p = 1_000 * N;
        uint96 sec = uint96(book.securityFor(p, RATE, 12_500)) - 1;
        vm.prank(ada);
        uint256 id = book.openLoan(landlord, p, sec, FLOOR, 7 days);
        vm.prank(pool);
        vm.expectRevert(LoanBook.NotEnoughSecurity.selector);
        book.disburse(id, RATE, 12_500);
    }

    function test_floor_above_market_is_refused() public {
        uint96 p = 1_000 * N;
        uint96 sec = uint96(book.securityFor(p, RATE, 12_500));
        vm.prank(ada);
        uint256 id = book.openLoan(landlord, p, sec, RATE + 1, 7 days);
        vm.prank(pool);
        vm.expectRevert(LoanBook.RateBelowFloor.selector);
        book.disburse(id, RATE, 12_500);
    }

    function test_daily_cap() public {
        usdt.mint(ada, 100 * D);
        for (uint256 i; i < 3; i++) _openAndPay(3_000 * N);
        uint256 id = _open(1_001 * N);
        vm.prank(pool);
        vm.expectRevert(LoanBook.OverDailyCap.selector);
        book.disburse(id, RATE, 12_500);
        skip(1 days);
        uint256 id2 = _open(1_001 * N);
        vm.prank(pool);
        book.disburse(id2, RATE, 12_500);
    }

    function test_limits_on_open() public {
        vm.startPrank(ada);
        vm.expectRevert(LoanBook.BadAmount.selector);
        book.openLoan(landlord, 499 * N, 1 * D, FLOOR, 7 days);
        vm.expectRevert(LoanBook.BadAmount.selector);
        book.openLoan(landlord, 3_001 * N, 3 * D, FLOOR, 7 days);
        vm.expectRevert(LoanBook.BadRecipient.selector);
        book.openLoan(ada, 1_000 * N, 1 * D, FLOOR, 7 days);
        vm.expectRevert(LoanBook.BadRecipient.selector);
        book.openLoan(pool, 1_000 * N, 1 * D, FLOOR, 7 days);
        vm.expectRevert(LoanBook.BadTerm.selector);
        book.openLoan(landlord, 1_000 * N, 1 * D, FLOOR, 31 days);
        vm.stopPrank();
    }

    // ------------------------------------------------------------- settlement

    function test_settle_only_when_overdue_or_thin() public {
        uint256 id = _openAndPay(2_000 * N);
        vm.prank(pool);
        vm.expectRevert(LoanBook.NotDue.selector);
        book.settle(id, RATE);

        skip(14 days + 3 days + 1);
        uint256 secur = book.loan(id).security;
        uint256 need = book.usdtToClose(id, RATE);
        vm.prank(pool);
        book.settle(id, RATE);
        assertEq(usdt.balanceOf(pool), need);
        assertEq(usdt.balanceOf(ada), 20 * D - secur + (secur - need), "the rest goes back");
        assertEq(uint8(book.loan(id).status), uint8(LoanBook.Status.Settled));
    }

    function test_settle_when_naira_strengthens() public {
        uint256 id = _openAndPay(2_000 * N);
        // naira strengthens ~20%: security now below 110% of the debt
        uint64 strong = 1_150_000_000;
        // floor protects the borrower: settle at a rate below the floor is refused
        vm.prank(pool);
        vm.expectRevert(LoanBook.RateBelowFloor.selector);
        book.settle(id, strong);
    }

    function test_settle_thin_above_floor() public {
        // borrower who chose a low floor can be settled once security is thin
        uint96 p = 2_000 * N;
        uint96 sec = uint96(book.securityFor(p, RATE, 12_500));
        vm.prank(ada);
        uint256 id = book.openLoan(landlord, p, sec, 1_000_000_000, 14 days);
        vm.prank(pool);
        book.disburse(id, RATE, 12_500);
        uint64 strong = 1_250_000_000; // security 125% at 1440 -> ~108% at 1250
        vm.prank(pool);
        book.settle(id, strong);
        assertEq(uint8(book.loan(id).status), uint8(LoanBook.Status.Settled));
        assertEq(usdt.balanceOf(address(book)), 0);
    }

    // ------------------------------------------------------------------ fuzz

    function testFuzz_collect_never_overcharges(uint96 principal, uint96 pay, uint64 rate) public {
        principal = uint96(bound(principal, 500 * N, 3_000 * N));
        rate = uint64(bound(rate, FLOOR, 3_000_000_000));
        uint96 sec = uint96(book.securityFor(principal, RATE, 12_500));
        usdt.mint(ada, 1_000 * D);
        vm.prank(ada);
        uint256 id = book.openLoan(landlord, principal, sec, FLOOR, 14 days);
        vm.prank(pool);
        book.disburse(id, RATE, 12_500);

        uint256 owed = book.outstanding(id);
        pay = uint96(bound(pay, 1, 1_000 * D));
        uint256 poolBefore = usdt.balanceOf(pool);
        vm.prank(pool);
        book.collect(id, pay, rate);
        uint256 taken = usdt.balanceOf(pool) - poolBefore;
        // never more USDT than needed to close at this rate (rounded up by one unit)
        assertLe(taken, owed * 1e6 / rate + 1);
        assertLe(taken, pay);
    }

    // ------------------------------------------------- credit by person

    address agentOf = makeAddr("agent");
    bytes32 constant PERSON = keccak256("person-1");
    bytes32 constant REF = keccak256("x402-settlement");

    function test_ids_start_after_the_earlier_book() public {
        assertEq(_open(1_000 * N), 101);
        assertEq(_open(1_000 * N), 102);
    }

    function test_verified_person_leaves_less_security() public {
        uint96 p = 1_000 * N;
        uint96 half = uint96(book.securityFor(p, RATE, 5_000));
        vm.prank(ada);
        uint256 id = book.openLoan(landlord, p, half, FLOOR, 14 days);
        vm.prank(pool);
        vm.expectRevert(LoanBook.NotEnoughSecurity.selector);
        book.disburse(id, RATE, 12_500); // a stranger would need 125%
        vm.prank(pool);
        book.disburse(id, RATE, 5_000);
        assertEq(book.loan(id).securityBps, 5_000);
        assertEq(cngn.balanceOf(landlord), p);
    }

    function test_security_never_asked_above_default() public {
        uint256 id = _open(1_000 * N);
        vm.prank(pool);
        vm.expectRevert(LoanBook.BadSecurityBps.selector);
        book.disburse(id, RATE, 12_501);
    }

    function test_zero_security_loan_for_a_trusted_person() public {
        vm.prank(ada);
        uint256 id = book.openLoan(landlord, 1_000 * N, 0, FLOOR, 14 days);
        vm.prank(pool);
        book.disburse(id, RATE, 0);
        uint256 need = book.usdtToClose(id, RATE);
        vm.prank(pool);
        book.collect(id, uint96(need), RATE);
        assertEq(uint8(book.loan(id).status), uint8(LoanBook.Status.Closed));
    }

    function test_zero_security_overdue_records_the_shortfall() public {
        vm.prank(ada);
        uint256 id = book.openLoan(landlord, 1_000 * N, 0, FLOOR, 1 days);
        vm.prank(pool);
        book.disburse(id, RATE, 0);
        vm.warp(block.timestamp + 1 days + 3 days + 1);
        vm.prank(pool);
        book.settle(id, RATE);
        assertEq(uint8(book.loan(id).status), uint8(LoanBook.Status.Settled));
    }

    function test_half_security_is_not_thin_at_the_same_rate() public {
        uint96 p = 2_000 * N;
        uint96 sec = uint96(book.securityFor(p, RATE, 5_000));
        vm.prank(ada);
        uint256 id = book.openLoan(landlord, p, sec, FLOOR, 14 days);
        vm.prank(pool);
        book.disburse(id, RATE, 5_000);
        vm.prank(pool);
        vm.expectRevert(LoanBook.NotDue.selector);
        book.settle(id, RATE);
    }

    function _poolHoldsX402(uint96 amount) internal {
        usdt.mint(pool, amount); // what the agent paid the pool over x402
        vm.prank(pool);
        usdt.approve(address(book), type(uint256).max);
    }

    function _openForAgent(uint96 p, uint16 bps) internal returns (uint256 id, uint96 sec) {
        sec = uint96(book.securityFor(p, RATE, bps));
        _poolHoldsX402(sec);
        vm.prank(pool);
        id = book.openLoanFor(agentOf, landlord, p, sec, FLOOR, 7 days, PERSON);
        vm.prank(pool);
        book.disburse(id, RATE, bps);
    }

    function test_agent_loan_opened_by_pool_and_repaid_over_x402() public {
        (uint256 id, uint96 sec) = _openForAgent(1_000 * N, 5_000);
        assertEq(book.loan(id).borrower, agentOf);
        assertEq(usdt.balanceOf(address(book)), sec, "security held by the book");
        uint256 need = book.usdtToClose(id, RATE);
        usdt.mint(pool, need); // the agent pays the pool over x402
        vm.expectEmit(true, true, false, false);
        emit LoanBook.RepaymentRecorded(id, REF);
        vm.prank(pool);
        book.recordRepayment(id, uint96(need), RATE, REF);
        assertEq(uint8(book.loan(id).status), uint8(LoanBook.Status.Closed));
        assertEq(usdt.balanceOf(agentOf), sec, "security back to the agent");
    }

    function test_open_for_emits_the_person() public {
        uint96 p = 1_000 * N;
        uint96 sec = uint96(book.securityFor(p, RATE, 5_000));
        _poolHoldsX402(sec);
        vm.expectEmit(true, true, true, false);
        emit LoanBook.OpenedFor(101, agentOf, PERSON);
        vm.prank(pool);
        book.openLoanFor(agentOf, landlord, p, sec, FLOOR, 7 days, PERSON);
    }

    function test_only_pool_opens_for_and_records() public {
        vm.prank(stranger);
        vm.expectRevert(LoanBook.NotPool.selector);
        book.openLoanFor(agentOf, landlord, 1_000 * N, 0, FLOOR, 7 days, PERSON);
        (uint256 id,) = _openForAgent(1_000 * N, 5_000);
        vm.prank(stranger);
        vm.expectRevert(LoanBook.NotPool.selector);
        book.recordRepayment(id, 1 * D, RATE, REF);
    }

    function test_record_repayment_guards() public {
        (uint256 id,) = _openForAgent(1_000 * N, 5_000);
        vm.startPrank(pool);
        vm.expectRevert(LoanBook.BadAmount.selector);
        book.recordRepayment(id, 1 * D, RATE, bytes32(0));
        vm.expectRevert(LoanBook.BadAmount.selector);
        book.recordRepayment(id, 0, RATE, REF);
        vm.expectRevert(LoanBook.RateBelowFloor.selector);
        book.recordRepayment(id, 1 * D, FLOOR - 1, REF);
        vm.stopPrank();
    }

    function test_open_for_needs_a_borrower_and_a_real_recipient() public {
        vm.startPrank(pool);
        vm.expectRevert(LoanBook.NotBorrower.selector);
        book.openLoanFor(address(0), landlord, 1_000 * N, 0, FLOOR, 7 days, PERSON);
        vm.expectRevert(LoanBook.BadRecipient.selector);
        book.openLoanFor(agentOf, agentOf, 1_000 * N, 0, FLOOR, 7 days, PERSON);
        vm.stopPrank();
    }

    function testFuzz_recorded_repayment_never_over_credits(uint96 paid, uint64 rate) public {
        rate = uint64(bound(rate, FLOOR, 3 * uint256(RATE)));
        paid = uint96(bound(paid, 1, 1_000 * D));
        (uint256 id, uint96 sec) = _openForAgent(2_000 * N, 5_000);
        vm.prank(pool);
        book.recordRepayment(id, paid, rate, REF);
        LoanBook.Loan memory l = book.loan(id);
        assertLe(l.repaid, l.principal + l.fee, "never credits more than owed");
        if (l.status == LoanBook.Status.Closed) assertEq(usdt.balanceOf(agentOf), sec, "security back once");
        else assertEq(usdt.balanceOf(address(book)), sec, "security still held");
    }

    function testFuzz_security_check_matches_securityFor(uint96 p, uint16 bps) public {
        p = uint96(bound(p, 500 * N, 3_000 * N));
        bps = uint16(bound(bps, 0, 12_500));
        uint96 sec = uint96(book.securityFor(p, RATE, bps));
        vm.prank(ada);
        uint256 id = book.openLoan(landlord, p, sec, FLOOR, 14 days);
        vm.prank(pool);
        book.disburse(id, RATE, bps); // exactly enough always passes
        assertEq(uint8(book.loan(id).status), uint8(LoanBook.Status.Active));
    }
}
