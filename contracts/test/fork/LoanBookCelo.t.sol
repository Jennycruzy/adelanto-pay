// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {LoanBook, IERC20} from "../../src/LoanBook.sol";

interface IERC20Full is IERC20 {
    function balanceOf(address) external view returns (uint256);
    function approve(address, uint256) external returns (bool);
}

/// Runs against Celo mainnet state with the real USDT and cNGN contracts.
/// Skipped unless CELO_RPC_URL is set: `CELO_RPC_URL=https://forno.celo.org forge test --mp 'test/fork/*'`
contract LoanBookCeloTest is Test {
    IERC20Full constant USDT = IERC20Full(0x48065fbBE25f71C9282ddf5e1cD6D6A887483D5e);
    IERC20Full constant CNGN = IERC20Full(0xF6829D7393dAe24509eb1E52eE8e572e2E271a4f);
    // A holder of both tokens on mainnet (the Uniswap v3 USDT/cNGN pool), used only to fund test accounts.
    address constant HOLDER = 0x6519d56Eb0A69FC0338657784c783B169b8f7d32;

    LoanBook book;
    address pool = makeAddr("pool");
    address ada = makeAddr("ada");
    address shop = makeAddr("shop");
    uint64 constant RATE = 1_440_000_000;
    bool live;

    function setUp() public {
        string memory rpc = vm.envOr("CELO_RPC_URL", string(""));
        if (bytes(rpc).length == 0) return;
        vm.createSelectFork(rpc);
        live = true;
        book = new LoanBook(pool, USDT, CNGN, 150, 12_500, 11_000, 500e6, 3_000e6, 10_000e6, 30 days);
        vm.startPrank(HOLDER);
        CNGN.transfer(pool, 20_000e6);
        USDT.transfer(ada, 10e6);
        vm.stopPrank();
        vm.prank(pool);
        CNGN.approve(address(book), type(uint256).max);
        vm.prank(ada);
        USDT.approve(address(book), type(uint256).max);
    }

    function test_real_tokens_full_loan() public {
        if (!live) return;
        uint96 p = 2_000e6;
        uint96 sec = uint96(book.securityFor(p, RATE, 12_500));
        vm.prank(ada);
        uint256 id = book.openLoan(shop, p, sec, 1_396_800_000, 7 days);
        vm.prank(pool);
        book.disburse(id, RATE, 12_500);
        assertEq(CNGN.balanceOf(shop), p, "shop received real cNGN");

        uint256 need = book.usdtToClose(id, RATE);
        vm.prank(pool);
        book.collect(id, uint96(need), RATE);
        assertEq(uint8(book.loan(id).status), uint8(LoanBook.Status.Closed));
        assertEq(USDT.balanceOf(address(book)), 0);
        assertEq(USDT.balanceOf(pool), need);
    }

    function test_real_cngn_repay() public {
        if (!live) return;
        uint96 p = 1_000e6;
        uint96 sec = uint96(book.securityFor(p, RATE, 12_500));
        vm.prank(ada);
        uint256 id = book.openLoan(shop, p, sec, 1_396_800_000, 7 days);
        vm.prank(pool);
        book.disburse(id, RATE, 12_500);
        vm.startPrank(shop);
        CNGN.approve(address(book), type(uint256).max);
        book.repay(id, 1_015e6 - 15e6); // shop pays back most of it in cNGN
        vm.stopPrank();
        assertEq(book.outstanding(id), 15e6);
    }

    function test_real_tokens_agent_loan_over_x402() public {
        if (!live) return;
        address agent = makeAddr("agent");
        uint96 p = 1_000e6;
        uint96 sec = uint96(book.securityFor(p, RATE, 5_000));
        vm.prank(HOLDER);
        USDT.transfer(pool, 5e6); // stands in for security + repayment the agent paid the pool over x402
        vm.prank(pool);
        USDT.approve(address(book), type(uint256).max);
        vm.prank(pool);
        uint256 id = book.openLoanFor(agent, shop, p, sec, 1_396_800_000, 7 days, keccak256("person"));
        vm.prank(pool);
        book.disburse(id, RATE, 5_000);
        assertEq(CNGN.balanceOf(shop), p, "shop received real cNGN");
        uint256 need = book.usdtToClose(id, RATE);
        vm.prank(pool);
        book.recordRepayment(id, uint96(need), RATE, keccak256("x402"));
        assertEq(uint8(book.loan(id).status), uint8(LoanBook.Status.Closed));
        assertEq(USDT.balanceOf(agent), sec, "security back to the agent in real USDT");
    }
}
